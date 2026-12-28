const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');

// Each worker has its own keys, SQLite database and encrypted loopback server.
if (!isMainThread) {
  const { home, name } = workerData;
  fs.mkdirSync(home);
  Object.assign(process.env, {
    ALETHEIA_HOME: home,
    ALETHEIA_TEST_MEMORY: '1',
    TEAM_SETTINGS_JSON: path.join(home, 'settings.json'),
  });
  fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
  const db = require('../src/db'),
    net = require('../src/projects/transport'),
    devices = require('../src/projects/devices'),
    model = require('../src/projects/model'),
    roster = require('../src/projects/roster');
  const keys = devices.keys(),
    request = net.request;
  let ports;
  net.addresses = () => ['127.0.0.1'];
  net.request = (k, d, body) => request(k, d, body, ports[d.public_key]);
  let enabled = true;
  const server = net.serve(keys, (...args) => enabled && devices.allowed(...args), devices.handle);
  server.listen(0, '127.0.0.1', () =>
    parentPort.postMessage({ pub: keys.pub, port: server.address().port })
  );
  db.prepare("INSERT INTO categories(name) VALUES('category')").run();
  for (const title of [name, 'private'])
    db.prepare(
      "INSERT INTO schedules(category_id,title,planned_start,planned_end) VALUES(1,?,'2026-12-15','2026-12-16')"
    ).run(title);
  const { id } = model.save({ title: '동명 프로젝트', alias: name, ids: [1] });
  model.save({ title: '별도 프로젝트', alias: name, ids: [2] });
  for (const [body, scope, exclude] of [
    ['공유', id, 0],
    ['별도', id + 1, 0],
    ['제외', id, 1],
  ]) {
    const r = db
      .prepare("INSERT INTO reports(report_date,body,exclude_from_team) VALUES('2026-12-15',?,?)")
      .run(body, exclude);
    db.prepare('INSERT INTO local_reports VALUES(?,?)').run(r.lastInsertRowid, scope);
  }
  model.save({ title: '세 번째', alias: name, ids: [] });
  let chosen = id;
  const args = (device) => ({ id: chosen, device, rev: model.project(chosen).rev });
  const peer = (label) => devices.rows().find((d) => d.label === label);
  const ids = {};
  const actions = {
    ports: (values) => {
      ports = values;
    },
    code: () => devices.issue({ ip: '127.0.0.1', name }).code,
    join: (code) => devices.join({ code, name }),
    approve: (label) => devices.approve(peer(label).id),
    choose: (offset) => {
      chosen = id + offset;
    },
    online: (value) => {
      enabled = value;
    },
    leave: () => roster.leave(args()),
    uid: () => model.project(chosen).uid,
    lookup: async ([label, uid]) => {
      try {
        return (await devices.read(peer(label).id, uid)).alias;
      } catch (e) {
        return e.message;
      }
    },
    direct: (label) => roster.configure({ ...args(peer(label).id), scope: 'summary' }),
    invite: (label) =>
      roster.configure({ ...args(peer(label).id), scope: 'full', invite: true, team: true }),
    poll: () => Promise.all(devices.rows().map(devices.poll)),
    accept: async (label) => {
      const d = devices.info().devices.find((d) => d.label === label);
      const offer = d.offers.find((o) => o.team && o.title === model.project(chosen).name);
      assert.ok(offer?.invite);
      return roster.configure({
        ...args(d.id),
        scope: 'full',
        team: true,
        reply: offer.invite,
        source: offer.source,
      });
    },
    view: () => model.list(),
    remove: (label) =>
      roster.remove({
        ...args(),
        person: model.roster(chosen).find((r) => r.device === peer(label).id).id,
      }),
    expire: () => {
      const clock = Date.now;
      Date.now = () => clock() + 120000;
    },
    stop: (label) =>
      db
        .prepare('DELETE FROM device_shares WHERE project=? AND device=?')
        .run(chosen, peer(label).id),
    read: async (label) => {
      const device = peer(label).id;
      const s = model.peers().find((s) => s.code === device && s.project === chosen);
      if (s) ids[label] = s.uid;
      try {
        return await devices.read(device, ids[label]);
      } catch (e) {
        return e.message;
      }
    },
    archive: async (label) => {
      const device = peer(label).id,
        s = model.peers().find((s) => s.code === device && s.project === chosen);
      try {
        return await devices.company(device, s.uid, { part: 'info' });
      } catch (e) {
        return e.message;
      }
    },
    details: async (label) => {
      const device = peer(label).id,
        s = model.peers().find((s) => s.code === device && s.project === chosen);
      try {
        return JSON.parse(
          Buffer.from(
            (await devices.collaboration(device, s.uid, { part: 'view', offset: 0 })).bytes,
            'base64'
          )
        );
      } catch (e) {
        return e.message;
      }
    },
    offers: (label) => model.offers(peer(label).id),
  };
  parentPort.on('message', async ([action, value]) => {
    try {
      parentPort.postMessage({ value: await actions[action](value) });
    } catch (e) {
      parentPort.postMessage({ error: e.stack });
    }
  });
} else {
  async function start(t, names) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-team-')),
      ports = {},
      workers = [];
    t.after(async () => {
      await Promise.all(workers.map((w) => w.terminate()));
      fs.rmSync(root, { recursive: true, force: true });
    });
    const all = await Promise.all(
      names.map(async (name) => {
        const w = new Worker(__filename, { workerData: { home: path.join(root, name), name } });
        workers.push(w);
        const [{ pub, port }] = await once(w, 'message');
        ports[pub] = port;
        return async (...args) => {
          w.postMessage(args);
          const [reply] = await once(w, 'message');
          if (reply.error) throw Error(reply.error);
          return reply.value;
        };
      })
    );

    for (const x of all) await x('ports', ports);

    return all;
  }
  require('node:test').test(
    'four PCs form independent project meshes, reconcile offline additions and remove only the chosen admission',
    { timeout: 20000 },
    async (t) => {
      const names = ['A', 'B', 'C', 'D'];
      const all = await start(t, names);
      const [a, b, c, d] = all;
      const rounds = async (clients = all, count = 4) => {
        for (let i = 0; i < count; i++) await Promise.all(clients.map((x) => x('poll')));
      };
      const select = async (index) => Promise.all(all.map((x) => x('choose', index)));
      const invite = async (from, to, pair = false) => {
        const x = all[names.indexOf(from)],
          y = all[names.indexOf(to)];
        if (pair) {
          await y('join', await x('code'));
          await x('approve', to);
          await rounds([x, y], 1);
          assert.deepEqual(await x('offers', to), []);
          assert.deepEqual(await y('offers', from), []);
        }
        await x('invite', to);
        await y('poll');
        assert.equal(
          await y('lookup', [from, await x('uid')]),
          'withdrawn',
          'pending membership is not access'
        );
        await y('accept', from);
        await rounds([x, y], 2);
      };
      async function verify(index, indices, summaryOnly = false) {
        await select(index);
        const ids = await Promise.all(all.map((x) => x('uid')));
        for (const i of indices) {
          const p = (await all[i]('view'))[index];
          assert.deepEqual(
            p.members.map((x) => x.alias).sort(),
            indices.filter((j) => j !== i).map((j) => names[j])
          );
          assert.equal(p.grants.length, indices.length - 1);
          for (const j of indices)
            if (i !== j) {
              assert.equal(await all[i]('lookup', [names[j], ids[j]]), names[j]);
              if (index === 0) {
                const result = await all[i]('details', names[j]);
                if (summaryOnly && i === 1 && j === 3) assert.equal(result, 'summary');
                else
                  assert.deepEqual(
                    result.reports.map((r) => r.body),
                    ['공유']
                  );
              }
            }
        }
      }
      await invite('A', 'B', true);
      await verify(0, [0, 1]);
      await invite('B', 'C', true);
      await rounds();
      await verify(0, [0, 1, 2]);
      await a('online', false);
      await b('expire');
      await c('expire');
      await rounds([b, c]);
      assert.equal((await c('read', 'B')).alias, 'B');
      assert.equal((await b('read', 'C')).alias, 'C');
      await invite('C', 'D', true);
      await rounds([b, c, d]);
      assert.equal((await b('read', 'D')).alias, 'D');
      assert.equal((await d('read', 'B')).alias, 'B');
      await a('online', true);
      await rounds();
      await verify(0, [0, 1, 2, 3]);
      await select(1);
      await invite('A', 'C');
      // Two invitations to one PC. D accepts C's, and A's pending request
      // must neither strand the link nor create a second grant.
      await a('invite', 'D');
      await invite('C', 'D');
      await rounds();
      await verify(1, [0, 2, 3]);
      assert.equal(await b('lookup', ['A', await a('uid')]), 'withdrawn');
      await select(2);
      await invite('B', 'D');
      await rounds();
      await verify(2, [1, 3]);
      assert.equal(await c('lookup', ['D', await d('uid')]), 'withdrawn');
      await select(0);
      await d('online', false);
      await a('leave');
      await rounds([b, c]);
      await a('online', false);
      await d('online', true);
      await rounds([b, c, d]);
      await verify(0, [1, 2, 3]);
      // D was invited by C. B can also exclude D and the decision reaches
      // D through C, even if B has shut down by then.
      await d('online', false);
      await b('remove', 'D');
      await rounds([b, c]);
      await b('online', false);
      await d('online', true);
      await rounds([c, d]);
      assert.equal((await d('view'))[0].team, '');
      assert.equal(await d('lookup', ['C', await c('uid')]), 'withdrawn');
      await a('online', true);
      await b('online', true);
      await rounds();
      await verify(0, [1, 2]);
      await verify(1, [0, 2, 3]);
      await verify(2, [1, 3]);
      await select(0);
      await d('direct', 'B');
      await invite('C', 'D');
      await rounds();
      await verify(0, [1, 2, 3], true);
      await d('leave');
      await rounds();
      assert.equal((await d('view'))[0].grants[0].collaboration, 0);
      assert.equal(await b('lookup', ['D', await d('uid')]), 'D');
      assert.equal(await c('lookup', ['D', await d('uid')]), 'withdrawn');
    }
  );
  require('node:test').test(
    'three peers accept one team each, exchange only that project, and honor revocation',
    { timeout: 20000 },
    async (t) => {
      const all = await start(t, ['H', 'A', 'B']);
      const [host, a, b] = all;
      for (const [x, name] of [
        [a, 'A'],
        [b, 'B'],
      ]) {
        await x('join', await host('code'));
        await host('approve', name);
        await x('poll');
        await host('poll');
        await host('invite', name);
        await x('poll');
      }
      await a('accept', 'H');
      await host('poll');
      await a('poll');
      assert.equal((await a('view'))[0].roster.length, 1);
      assert.equal((await b('view'))[0].grants.length, 0);
      await b('accept', 'H');
      await host('poll');
      await a('poll');
      assert.equal(
        (await a('offers', 'B')).length,
        0,
        'the second peer must confirm membership directly'
      );
      await b('poll');
      for (let i = 0; i < 3; i++) for (const x of all) await x('poll');
      for (const x of all) {
        const [team, other] = await x('view');
        assert.equal(team.roster.length, 2);
        assert.equal(team.members.length, 2);
        assert.equal(team.grants.length, 2);
        assert.ok(team.grants.every((g) => g.collaboration && !g.paused));
        assert.deepEqual(
          team.members.map((m) => m.rows.map((s) => s.title)),
          team.members.map((m) => [m.alias])
        );
        assert.equal(other.members.length + other.grants.length + other.roster.length, 0);
      }
      const details = await b('details', 'A');
      assert.equal(details.rows.length, 1);
      assert.deepEqual(
        details.reports.map((r) => r.body),
        ['공유']
      );
      assert.equal(await b('archive', 'A'), 'consent');
      await a('expire');
      assert.equal((await b('read', 'A')).alias, 'A');
      assert.equal((await b('details', 'A')).reports.length, 1);
      await a('poll');
      assert.equal((await b('read', 'A')).alias, 'A');
      await a('read', 'B');
      const rejoin = async () => {
        await host('invite', 'A');
        await a('poll');
        await a('accept', 'H');
        for (let i = 0; i < 3; i++) for (const x of all) await x('poll');
      };
      await host('remove', 'A');
      for (const x of all) await x('poll');
      assert.equal(await a('read', 'B'), 'withdrawn');
      assert.equal(await b('read', 'A'), 'withdrawn');
      await rejoin();
      for (const [from, to] of [
        [a, 'B'],
        [b, 'A'],
      ]) {
        const view = await from('details', to);
        assert.deepEqual(
          view.reports.map((r) => r.body),
          ['공유']
        );
      }
      await a('stop', 'B');
      await a('poll');
      assert.equal(await b('read', 'A'), 'withdrawn');
      await host('remove', 'A');
      await b('poll');
      assert.equal(await a('read', 'B'), 'withdrawn');
      await a('poll');
      assert.equal((await a('view'))[0].team, '');
      assert.equal((await a('view'))[0].grants.length, 0);
      assert.equal((await b('view'))[0].grants.length, 1);
      await rejoin();
      assert.equal(await b('read', 'A'), 'withdrawn', 'an explicit stop survives rejoining');
    }
  );
}
