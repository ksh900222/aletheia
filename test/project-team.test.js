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
  const server = net.serve(keys, devices.allowed, devices.handle);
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
  const args = (device) => ({ id, device, rev: model.project(id).rev });
  const peer = (label) => devices.rows().find((d) => d.label === label);
  const actions = {
    ports: (values) => {
      ports = values;
    },
    code: () => devices.issue({ ip: '127.0.0.1', name }).code,
    join: (code) => devices.join({ code, name }),
    approve: (label) => devices.approve(peer(label).id),
    invite: (label) => roster.configure(args(peer(label).id)),
    poll: () => Promise.all(devices.rows().map(devices.poll)),
    accept: async (label) => {
      const d = devices.info().devices.find((d) => d.label === label);
      const offer = d.offers.find((o) => o.team);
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
      roster.remove({ ...args(), person: model.roster(id).find((r) => r.device === peer(label).id).id }),
    expire: () => db.prepare('UPDATE team_links SET seen=0').run(),
    stop: (label) =>
      db.prepare('DELETE FROM device_shares WHERE project=? AND device=?').run(id, peer(label).id),
    read: async (label) => {
      const device = peer(label).id;
      const s = model.peers().find((s) => s.code === device);
      try {
        return await devices.read(device, s.uid);
      } catch (e) {
        return e.message;
      }
    },
    archive: async (label) => {
      const device = peer(label).id,
        s = model.peers().find((s) => s.code === device);
      try {
        return await devices.company(device, s.uid, { part: 'info' });
      } catch (e) {
        return e.message;
      }
    },
    details: async (label) => {
      const device = peer(label).id,
        s = model.peers().find((s) => s.code === device);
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
  require('node:test').test(
    'three peers accept one team each, exchange only that project, and honor revocation',
    { timeout: 20000 },
    async (t) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-team-')),
        ports = {},
        workers = [];
      t.after(async () => {
        await Promise.all(workers.map((w) => w.terminate()));
        fs.rmSync(root, { recursive: true, force: true });
      });
      const [host, a, b] = await Promise.all(
        ['H', 'A', 'B'].map(async (name) => {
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
      const all = [host, a, b];
      for (const x of all) await x('ports', ports);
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
      await a('poll');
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
      assert.equal(await b('read', 'A'), 'withdrawn');
      assert.equal(await b('details', 'A'), 'withdrawn');
      await a('poll');
      assert.equal((await b('read', 'A')).alias, 'A');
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
      for (const [from, to] of [[a, 'B'], [b, 'A']]) {
        const view = await from('details', to);
        assert.deepEqual(view.reports.map(r => r.body), ['공유']);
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
