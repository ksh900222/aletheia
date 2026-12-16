const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const test = require('node:test');
const ip = '127.0.0.1';

if (!isMainThread) {
  const home = workerData;
  Object.assign(process.env, {
    ALETHEIA_HOME: home,
    ALETHEIA_TEST_MEMORY: '0',
    TEAM_SETTINGS_JSON: path.join(home, 'data/team_settings.json'),
  });
  delete process.env.ALETHEIA_TEST_UPLOADS;
  const db = require('../src/db'),
    net = require('../src/projects/transport'),
    devices = require('../src/projects/devices'),
    personal = require('../src/projects/personal'),
    model = require('../src/projects/model');
  const os = require('node:os');
  const pc = path.basename(home);
  os.hostname = () => (pc === 'a' ? 'VNV-WIN' : 'LAB-' + pc);
  os.platform = () => (pc === 'a' ? 'win32' : 'linux');
  os.version = () => 'Ubuntu';
  const keys = devices.keys(),
    request = net.request;
  let ports;
  net.addresses = () => ['10.90.80.70', ip, '192.168.3.77'];
  net.request = (k, d, body) => request(k, d, body, ports[d.public_key]);
  const server = net.serve(keys, devices.allowed, devices.handle);
  server.listen(0, ip, () =>
    parentPort.postMessage({ pub: keys.pub, port: server.address().port })
  );
  const actions = {
    ports: (data) => {
      ports = data;
    },
    code: (personal = true) => devices.issue({ ip, name: '김석현', personal }).code,
    join: (code) => devices.join({ code, name: '다른 이름' }),
    approve: ({ id, own = true }) => devices.approve(id, 'incoming', own),
    forget: (id) => devices.forget(id),
    info: () => devices.info(),
    rename: (hostname) => {
      os.hostname = () => hostname;
    },
    clearMachines: () => db.exec('DELETE FROM personal_machines') && true,
    machineCount: () => db.prepare('SELECT count(1) FROM personal_machines').pluck().get(),
    exported: () => require('../src/team/exporter').collectSnapshot(),
    legacy: () => {
      const notes = require('../src/projects/personalReports');
      const parts = [
        { at: Date.parse('2026-12-16T14:00:00Z'), slot: 0, text: '작업 1' },
        { at: Date.parse('2026-12-16T19:00:00Z'), slot: 1, text: '작업 2' },
      ];
      const body = '[2026-12-16 23:00 · A컴퓨터]\n작업 1\n\n[2026-12-17 04:00 · B컴퓨터]\n작업 2';
      const id = db
        .prepare("INSERT INTO reports(report_date,body) VALUES('2026-12-17',?)")
        .run(body).lastInsertRowid;
      notes.store(id, body, parts);
      const row = { id, body };
      const view = notes.ownerView()(row);
      notes.record(id, view.body + '\n후속', row, view.body);
      const recorded = JSON.parse(
        db.prepare('SELECT parts FROM personal_notes WHERE report=?').pluck().get(id)
      );
      return {
        view,
        texts: recorded.map((x) => x.text),
        stored: db.prepare('SELECT body FROM reports WHERE id=?').pluck().get(id),
      };
    },
    poll: async () => {
      await devices.personalPoll();
      return personal.info(() => null);
    },
    resolve: (data) => personal.resolve(data, keys),
    name: () => require('../src/team/settings').get().self.name,
    seed: ({ title, project }) => {
      const c = db.prepare('INSERT INTO categories(name) VALUES(?)').run(title).lastInsertRowid;
      const add = db.prepare(
        "INSERT INTO schedules(category_id,title,planned_start,planned_end) VALUES(?,?,'2026-12-17','2026-12-18')"
      );
      const a = add.run(c, title).lastInsertRowid,
        b = add.run(c, title + '2').lastInsertRowid;
      db.prepare(
        "INSERT INTO dependencies(pred_type,pred_id,succ_type,succ_id,link_type) VALUES('schedule',?,'schedule',?,'weak')"
      ).run(a, b);
      const id = model.save({ title: project, alias: '나', ids: [a, b] }).id;
      const r = db
        .prepare("INSERT INTO reports(report_date,body,exclude_from_team) VALUES('2026-12-17',?,1)")
        .run(title).lastInsertRowid;
      db.prepare('INSERT INTO local_reports VALUES(?,?)').run(r, id);
      db.prepare('INSERT INTO report_schedules VALUES(?,?)').run(r, a);
      const file = title + '.txt';
      fs.mkdirSync(path.join(home, 'uploads'), { recursive: true });
      const bytes = Buffer.alloc(1100000, title);
      fs.writeFileSync(path.join(home, 'uploads', file), bytes);
      db.prepare(
        "INSERT INTO attachments(report_id,kind,path,display_name,size_bytes) VALUES(?,'upload',?,?,?)"
      ).run(r, file, file, bytes.length);
    },
    move: (date) => db.prepare("UPDATE schedules SET planned_start=? WHERE title='A'").run(date),
    dates: () => db.prepare('SELECT title,planned_start FROM schedules ORDER BY title').all(),
    report: ([title, text, stamp]) => {
      const id = db
        .prepare(
          "INSERT INTO reports(report_date,body,created_at,updated_at) VALUES('2026-12-17',?,?,?)"
        )
        .run(text, stamp, stamp).lastInsertRowid;
      db.prepare('INSERT INTO report_schedules SELECT ?,id FROM schedules WHERE title=?').run(
        id,
        title
      );
    },
    bodies: (title) =>
      db
        .prepare(
          'SELECT body FROM reports r JOIN report_schedules rs ON r.id=rs.report_id JOIN schedules s ON s.id=rs.schedule_id WHERE s.title=?'
        )
        .pluck()
        .all(title),
    read: () =>
      db
        .prepare(
          `SELECT s.title,r.body,c.name,p.name project,p.alias,a.path file,s2.title other FROM schedules s
      JOIN categories c ON s.category_id=c.id JOIN report_schedules rs ON s.id=rs.schedule_id JOIN reports r ON rs.report_id=r.id
      JOIN attachments a ON a.report_id=r.id JOIN dependencies d ON d.pred_id=s.id JOIN schedules s2 ON d.succ_id=s2.id
      JOIN local_reports l ON l.item=r.id JOIN projects p ON p.id=l.project ORDER BY s.title`
        )
        .all()
        .map((r) => {
          assert.deepEqual(
            fs.readFileSync(path.join(home, 'uploads', r.file)),
            Buffer.alloc(1100000, r.name)
          );
          return r;
        }),
    edit: ([from, to]) =>
      db.prepare('UPDATE reports SET body=? WHERE body=?').run(to, from).changes,
    remove: (body) => db.prepare('DELETE FROM reports WHERE body=?').run(body).changes,
  };
  parentPort.on('message', async ([action, arg]) => {
    try {
      parentPort.postMessage({ result: await actions[action](arg) });
    } catch (err) {
      parentPort.postMessage({ error: err.message });
    }
  });
} else {
  async function setup(t) {
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'personal-check-'));
    const ports = {},
      workers = [];
    t.after(async () => {
      await Promise.all(workers.map((w) => w.terminate()));
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    });
    const peers = await Promise.all(
      ['a', 'b', 'c'].map(async (name) => {
        let worker;
        async function start() {
          worker = new Worker(__filename, { workerData: path.join(root, name) });
          workers.push(worker);
          const [{ pub, port }] = await once(worker, 'message');
          ports[pub] = port;
        }
        await start();
        const run = async (action, arg) => {
          const reply = once(worker, 'message');
          worker.postMessage([action, arg]);
          const [{ result, error }] = await reply;
          if (error) throw Error(error);
          return result;
        };
        run.stop = () => worker.terminate();
        run.restart = async () => {
          await start();
          for (const peer of peers) await peer('ports', ports);
        };
        return run;
      })
    );
    for (const peer of peers) await peer('ports', ports);
    return peers;
  }
  const poll = async (peer) => {
    const result = await peer('poll');
    for (const d of result.devices) if (d.error && d.error !== '연결 대기 중') assert.fail(d.error);
    return result;
  };
  const approve = async (a, b) => {
    const code = await a('code');
    await b('join', code);
    const id = code.split(':')[2];
    await a('approve', { id });
    return id;
  };
  test('ALM1 is purpose-bound, one-use and owner-approved. Three personal replicas merge and sync without the issuer', async (t) => {
    const [a, b, c] = await setup(t);
    await a('seed', { title: 'A', project: 'VnV' });
    await b('seed', { title: 'B', project: '개인' });
    const normal = await a('code', false);
    assert.match(normal, /^AL2:/);
    await assert.rejects(b('join', normal.replace('AL2', 'ALM1')));
    const code = await a('code');
    assert.match(code, /^ALM1:/);
    await assert.rejects(b('join', normal));
    await assert.rejects(b('join', code.replace('ALM1', 'AL2')));
    await b('join', code);
    await assert.rejects(c('join', code));
    const id = code.split(':')[2];
    await assert.rejects(a('approve', { id, own: false }));
    assert.equal(
      (await a('info')).personal.devices[0].number,
      (await b('info')).personal.devices[0].number
    );
    await poll(b);
    assert.equal((await b('read')).length, 1);
    await a('approve', { id });
    await poll(b);
    assert.equal(await b('name'), '김석현');
    await poll(a);
    const combined = await a('read');
    assert.deepEqual(combined, await b('read'));
    assert.deepEqual(
      combined.map((r) => [r.title, r.body, r.name, r.other, r.alias, r.project]),
      [
        ['A', 'A', 'A', 'A2', '김석현', 'VnV'],
        ['B', 'B', 'B', 'B2', '김석현', '개인'],
      ]
    );
    await approve(a, c);
    await poll(c);
    await poll(b);
    await poll(c);
    assert.equal((await c('info')).devices.length, 0);
    assert.equal((await c('info')).personal.devices.length, 2);
    await a.stop();
    await b('edit', ['A', 'mine']);
    await c('edit', ['B', 'other']);
    await poll(b);
    await poll(c);
    assert.deepEqual(
      (await b('read')).map((r) => r.body),
      ['mine', 'other']
    );
    assert.deepEqual(await b('read'), await c('read'));
    await b('edit', ['mine', 'first']);
    await c('edit', ['mine', 'second']);
    await poll(b);
    await poll(c);
    const merged = (await b('read'))[0].body;
    assert.match(merged, /\]\nfirst/);
    assert.match(merged, /\]\nsecond/);
    assert.doesNotMatch(merged, /컴퓨터|LAB-|VNV-WIN|127\.0\.0\.1/);
    assert.equal(merged, (await c('read'))[0].body);
    await b('remove', 'other');
    await poll(c);
    assert.equal((await c('read')).length, 1);
  });
  test('offline schedules catch up, competing schedule edits require a choice and daily entries across midnight converge once', async (t) => {
    const [a, b, c] = await setup(t);
    await a('seed', { title: 'A', project: 'VnV' });
    await approve(a, b);
    await poll(b);
    await approve(a, c);
    await poll(c);
    await poll(b);
    await c.stop();
    await a('move', '2026-12-13');
    await a('seed', { title: '새 일정', project: '업무' });
    await a('report', ['A2', '3번 작업을 했다', '2026-12-16 14:00:00']);
    await b('report', ['A2', '1번 작업을 했다', '2026-12-16 19:00:00']);
    await c.restart();
    const resumed = await poll(c);
    assert.ok(resumed.devices.every((d) => !d.conflicts));
    assert.deepEqual(await c('dates'), await a('dates'));
    const body = '[2026-12-16 23:00]\n3번 작업을 했다\n\n[2026-12-17 04:00]\n1번 작업을 했다';
    for (const peer of [b, a, c, b, a, c]) {
      await poll(peer);
      assert.deepEqual(await peer('bodies', 'A2'), [body]);
    }
    await a('move', '2026-12-09');
    await b('move', '2026-12-10');
    const conflict = (await poll(b)).devices.find((d) => d.conflicts);
    assert.equal(conflict.conflicts.length, 1);
    await b('resolve', { id: conflict.id, answers: { [conflict.conflicts[0].token]: 'remote' } });
    await poll(c);
    assert.deepEqual(await c('dates'), await a('dates'));
    assert.deepEqual(await b('dates'), await a('dates'));
  });
  test('personal machines refresh over approved links, survive restarts and stay out of team data', async (t) => {
    const [a, b, c] = await setup(t);
    const code = await a('code');
    await b('join', code);
    const pending = (await a('info')).personal;
    assert.equal(pending.devices[0].computer.hostname, 'LAB-b');
    assert.equal(pending.computer.ip, ip);
    assert.equal((await b('info')).personal.computer.ip, ip);
    assert.equal((await b('info')).personal.devices[0].computer.hostname, undefined);
    await a('approve', { id: code.split(':')[2] });
    await poll(b);
    const owner = (await a('info')).personal.computer;
    assert.deepEqual(owner, { hostname: 'VNV-WIN', os: 'Windows', ip, id: owner.id });
    assert.match(owner.id, /^[A-F0-9]{10}$/);
    assert.deepEqual((await b('info')).personal.devices[0].computer, owner);
    const { view, texts, stored } = await b('legacy');
    assert.match(stored, /A컴퓨터/);
    assert.doesNotMatch(view.body, /컴퓨터/);
    assert.deepEqual(texts, ['작업 1', '작업 2', '후속']);
    assert.deepEqual(
      view.personalSources.map((x) => x.machine.hostname),
      ['VNV-WIN', 'LAB-b']
    );
    assert.doesNotMatch(
      JSON.stringify(await b('exported')),
      /LAB-b|VNV-WIN|127\.0\.0\.1|personalSources/
    );
    await b('clearMachines');
    await poll(b);
    assert.deepEqual((await b('info')).personal.devices[0].computer, owner);
    await b.stop();
    await b.restart();
    assert.deepEqual((await b('info')).personal.devices[0].computer, owner);
    await a('rename', '새-PC');
    await poll(b);
    assert.deepEqual((await b('info')).personal.devices[0].computer, {
      ...owner,
      hostname: '새-PC',
    });
    await approve(a, c);
    const group = await poll(c);
    assert.equal(group.devices[1].computer.os, 'Ubuntu');
    assert.equal(group.devices[1].computer.hostname, 'LAB-b');
    assert.equal(new Set([group.computer.id, ...group.devices.map((d) => d.computer.id)]).size, 3);
    await c('forget', group.devices[0].id);
    assert.equal(await c('machineCount'), 0);
  });
  test('only one simultaneous request can succeed and rejection does not revive the code', async (t) => {
    const [a, b, c] = await setup(t);
    const code = await a('code');
    const result = await Promise.allSettled([b('join', code), c('join', code)]);
    assert.equal(result.filter((r) => r.status === 'fulfilled').length, 1);
    const [d] = (await a('info')).personal.devices;
    assert.equal(d.state, 'incoming');
    await a('forget', d.id);
    for (const peer of [a, b, c]) assert.equal((await peer('info')).personal.devices.length, 0);
    await assert.rejects(b('join', code));
    await assert.rejects(c('join', code));
  });
  test('same project name requires a choice. Revocation preserves data and stops sync', async (t) => {
    const [a, b] = await setup(t);
    await a('seed', { title: 'A', project: 'VnV' });
    await b('seed', { title: 'B', project: 'VnV' });
    const id = await approve(a, b);
    const [d] = (await poll(b)).devices;
    assert.equal(d.conflicts.length, 1);
    assert.equal((await b('read')).length, 1);
    await b('resolve', { id, answers: { [d.conflicts[0].token]: 'remote' } });
    await poll(a);
    assert.deepEqual(
      (await a('read')).map((r) => r.project),
      ['VnV', 'VnV']
    );
    await b('forget', id);
    assert.equal((await a('info')).personal.devices.length, 0);
    await b('edit', ['A', 'changed']);
    await poll(a);
    assert.equal((await a('read'))[0].body, 'A');
  });
}
