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
  const reportFor = db.prepare(
    'SELECT r.* FROM reports r JOIN report_schedules rs ON r.id=rs.report_id JOIN schedules s ON s.id=rs.schedule_id WHERE s.title=?'
  );
  const actions = {
    ports: (data) => {
      ports = data;
    },
    code: (personal = true) => devices.issue({ ip, name: '김석현', personal }).code,
    join: (code) => devices.join({ code, name: '다른 이름' }),
    approve: ({ id, own = true }) => devices.approve(id, 'incoming', own),
    forget: (id) => devices.forget(id),
    detach: (id) => devices.forget(id, false),
    profile: () => db.prepare('SELECT gid,slot FROM personal_profile').get(),
    legacyForget: () => {
      // 0.2.21 discarded these mappings after the last device disconnected.
      assert.equal(personal.rows().length, 0);
      db.exec(
        'DELETE FROM personal_profile; DELETE FROM personal_ids; DELETE FROM personal_versions; DELETE FROM personal_notes; DELETE FROM personal_members'
      );
    },
    skipIds: (tables) => {
      for (const table of tables)
        if (!db.prepare('UPDATE sqlite_sequence SET seq=10 WHERE name=?').run(table).changes)
          db.prepare('INSERT INTO sqlite_sequence VALUES(?,10)').run(table);
    },
    sameTitles: () => {
      db.exec(`UPDATE categories SET name='공통',created_at='2026-12-10 10:00:00',updated_at='2026-12-10 10:00:00';
        UPDATE schedules SET title='같은 제목',created_at='2026-12-10 10:00:00',updated_at='2026-12-10 10:00:00';`);
    },
    projectLinks: () =>
      db
        .prepare(
          `SELECT p.name AS project, r.body AS body, a.path AS path
      FROM projects p JOIN project_tasks pt ON p.id=pt.project JOIN report_schedules rs ON rs.schedule_id=pt.schedule
      JOIN reports r ON r.id=rs.report_id JOIN attachments a ON a.report_id=r.id ORDER BY p.name`
        )
        .all(),
    addTwins: () => {
      for (let i = 0; i < 2; i++) {
        const sid = db
          .prepare(
            `INSERT INTO schedules(category_id,title,planned_start,planned_end,created_at,updated_at)
          SELECT category_id,'반복','2026-12-17','2026-12-18','2026-12-01 00:00:00','2026-12-01 00:00:00' FROM schedules LIMIT 1`
          )
          .run().lastInsertRowid;
        db.prepare('INSERT INTO project_tasks SELECT id,? FROM projects LIMIT 1').run(sid);
      }
    },
    extraLinks: () => {
      db.exec(`INSERT INTO report_comments(report_id,author,body) SELECT id,'K','확인' FROM reports;
        INSERT INTO report_categories SELECT r.id,c.id FROM reports r CROSS JOIN categories c;
        INSERT INTO schedule_history(schedule_id,source,changes) SELECT id,'edit','{}' FROM schedules;`);
    },
    inventory: () => {
      const tables = [
        'projects',
        'categories',
        'schedules',
        'project_tasks',
        'schedule_tracking',
        'schedule_history',
        'dependencies',
        'reports',
        'report_schedules',
        'report_categories',
        'attachments',
        'report_comments',
      ];
      const counts = Object.fromEntries(
        tables.map((t) => [
          t,
          db
            .prepare('SELECT COUNT(*) FROM ' + t)
            .pluck()
            .get(),
        ])
      );
      return {
        counts,
        links: db
          .prepare(
            `SELECT c.name,s.title,s2.title other,r.body,r.report_date,att.display_name,comment.body comment FROM schedules s
        JOIN categories c ON c.id=s.category_id JOIN report_schedules rs ON rs.schedule_id=s.id JOIN reports r ON r.id=rs.report_id
        JOIN dependencies d ON d.pred_id=s.id JOIN schedules s2 ON s2.id=d.succ_id
        LEFT JOIN attachments att ON att.report_id=r.id LEFT JOIN report_comments comment ON comment.report_id=r.id ORDER BY s.title,r.body`
          )
          .all(),
        check: db.pragma('foreign_key_check'),
      };
    },
    legacyGroup: () => {
      db.exec('DROP TABLE personal_members; DROP TABLE personal_pairings;');
    },
    sources: (title) => {
      const row = reportFor.get(title);
      return require('../src/projects/personalReports').ownerView()(row)?.personalSources;
    },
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
    saveDate: ([date, time]) =>
      db
        .prepare("UPDATE schedules SET planned_start=?,updated_at=? WHERE title='A'")
        .run(date, time),
    savedDate: () =>
      db.prepare("SELECT planned_start,updated_at FROM schedules WHERE title='A'").get(),
    writeEntry: ([title, text, append = false]) => {
      const notes = require('../src/projects/personalReports');
      const report = reportFor.get(title);
      const source = notes.ownerView()(report).personalSources[0];
      const next = notes.edit(
        report,
        append
          ? { changes: [], append: text }
          : { changes: [{ key: source.key, text }], append: '' }
      );
      db.prepare('UPDATE reports SET body=? WHERE id=?').run(next.body, report.id);
      notes.store(report.id, next.body, next.parts);
    },
    oldDuplicate: (title) => {
      const report = reportFor.get(title);
      require('../src/projects/personalReports').store(report.id, report.body, [
        { at: 1000, slot: 0, text: report.body },
        { at: 2000, slot: 1, text: report.body },
      ]);
    },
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
  // Keep the native addon loaded while worker isolates are being torn down.
  new (require('better-sqlite3'))(':memory:').close();
  async function setup(t, names = ['a', 'b', 'c']) {
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'personal-check-'));
    const ports = {},
      workers = [];
    t.after(async () => {
      await Promise.all(workers.map((w) => w.terminate()));
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    });
    const peers = await Promise.all(
      names.map(async (name) => {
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

  const settled = async (...peers) => {
    for (const peer of peers) {
      const { devices } = await poll(peer);
      for (const d of devices) {
        assert.equal(d.state, 'approved');
        assert.equal(d.conflicts, undefined);
      }
    }
  };
  test('every PC can issue and register AL2 without changing its personal identity', async (t) => {
    const [a, b, c] = await setup(t);
    await approve(a, b);
    await settled(b, a);
    await a.stop();
    const profile = await b('profile');
    for (const [from, to] of [
      [b, c],
      [c, b],
    ]) {
      const code = await from('code', false);
      assert.match(code, /^AL2:/);
      await to('join', code);
      const id = code.split(':')[2];
      assert.equal((await c('info')).devices[0].label, '김석현');
      await from('approve', { id, own: false });
      assert.equal((await from('info')).devices[0].state, 'approved');
      assert.equal((await c('info')).personal.devices.length, 0);
      await from('forget', id);
      assert.deepEqual(await b('profile'), profile);
    }
  });
  for (const reverse of [false, true])
    test(
      'B can ' + (reverse ? 'register a code from' : 'issue a code to') + ' C while A is offline',
      async (t) => {
        const [a, b, c] = await setup(t);
        await a('seed', { title: 'A', project: 'one' });
        await c('seed', { title: 'C', project: 'three' });
        await approve(a, b);
        await settled(b, a);
        const original = await b('profile');
        await a.stop();
        const [from, to] = reverse ? [c, b] : [b, c];
        const code = await from('code');
        await to('join', code);
        await poll(b);
        await poll(c);
        assert.equal((await c('read')).length, 1);
        assert.equal((await b('read')).length, 1);
        await from('approve', { id: code.split(':')[2] });
        await settled(c, b, c);
        assert.deepEqual(await b('profile'), original);
        assert.equal((await c('profile')).gid, original.gid);
        assert.equal((await c('info')).personal.devices.length, 2);
        assert.equal((await c('read')).length, 2);
        assert.deepEqual(await c('read'), await b('read'));
        await a.restart();
        await settled(a, b, c);
        assert.equal((await a('info')).personal.devices.length, 2);
        await b.stop();
        await c('move', '2026-12-11');
        await settled(a, c);
        assert.deepEqual(await a('dates'), await c('dates'));
      }
    );
  test('rejoining either way preserves row identities, edits, deletions and report attribution over restarts', async (t) => {
    const [a, b] = await setup(t);
    await a('seed', { title: 'A', project: 'VnV' });
    await b('seed', { title: 'B', project: 'two' });
    const original = await approve(a, b);
    await settled(b, a);
    const profiles = await Promise.all([a('profile'), b('profile')]);
    await a('forget', original);
    await a('move', '2026-12-10');
    await a('edit', ['A', '수정됨']);
    await b('remove', 'B');
    await b('seed', { title: 'C', project: 'three' });
    await a('report', ['A2', 'A 기록', '2026-12-16 14:00:00']);
    await b('report', ['A2', 'B 기록', '2026-12-16 19:00:00']);
    await a.stop();
    await a.restart();
    await b.stop();
    await b.restart();
    for (const p of [a, b]) assert.equal((await p('info')).personal.devices.length, 0);
    const renewed = await approve(b, a);
    assert.notEqual(renewed, original);
    await settled(a, b, a);
    assert.deepEqual(await a('dates'), await b('dates'));
    assert.equal((await b('dates'))[0].planned_start, '2026-12-10');
    for (const p of [a, b]) {
      assert.deepEqual(
        (await p('read')).map((x) => x.body),
        ['수정됨', 'C']
      );
      assert.deepEqual(await p('bodies', 'B'), []);
      assert.deepEqual(
        (await p('sources', 'A2')).map((x) => [x.text, x.machine.hostname]),
        [
          ['A 기록', 'VNV-WIN'],
          ['B 기록', 'LAB-b'],
        ]
      );
    }
    await a('forget', renewed);
    await b('edit', ['수정됨', '두 번째']);
    await approve(a, b);
    await settled(b, a, b);
    assert.deepEqual(await a('bodies', 'A'), ['두 번째']);
    assert.deepEqual(await Promise.all([a('profile'), b('profile')]), profiles);
    assert.equal((await a('sources', 'A2')).length, 2);
  });
  test('simultaneous additions on separate PCs have distinct author IDs and exchange data', async (t) => {
    const peers = await setup(t, ['a', 'b', 'c', 'd']);
    const [a, b, c, d] = peers;
    await approve(a, b);
    await settled(b, a);
    await Promise.all([approve(a, c), approve(b, d)]);
    await settled(c, d, a, b, c, d);
    const profiles = await Promise.all(peers.map((p) => p('profile')));
    assert.equal(new Set(profiles.map((p) => p.slot)).size, 4);
    assert.equal(new Set(profiles.map((p) => p.gid)).size, 1);
    await a.stop();
    await b.stop();
    await c('seed', { title: 'C', project: 'C' });
    await d('seed', { title: 'D', project: 'D' });
    await settled(c, d, c);
    assert.deepEqual(
      (await c('read')).map((r) => r.body),
      ['C', 'D']
    );
    assert.deepEqual(await c('read'), await d('read'));
  });
  async function legacyDisconnect(a, b, id) {
    await a('detach', id);
    for (const peer of [a, b]) {
      await peer('legacyForget');
      await peer.stop();
      await peer.restart();
    }
  }
  for (const reverse of [false, true])
    test(
      'pre-0.2.22 disconnect recovers daily report references and all linked rows ' +
        (reverse ? 'in reverse' : 'with schedule ID gaps'),
      async (t) => {
        const [a, b] = await setup(t);
        await a(
          'skipIds',
          reverse
            ? [
                'projects',
                'categories',
                'schedules',
                'reports',
                'attachments',
                'report_comments',
                'dependencies',
                'schedule_history',
              ]
            : ['schedules']
        );
        await a('seed', { title: 'A', project: 'VnV' });
        await a('extraLinks');
        await a('report', ['A', '추가 기록', '2026-12-16 14:30:00']);
        const id = await approve(a, b);
        await settled(b, a);
        const original = await a('inventory');
        assert.deepEqual(await b('inventory'), original);
        await legacyDisconnect(a, b, id);
        const [issuer, recipient] = reverse ? [b, a] : [a, b];
        await approve(issuer, recipient);
        await settled(recipient, issuer, recipient);
        for (const peer of [a, b]) {
          assert.deepEqual(await peer('inventory'), original);
          assert.equal((await peer('read')).length, 1);
        }
        await b('move', '2026-12-12');
        await b('edit', ['A', '수정']);
        await settled(a, b);
        assert.deepEqual(await a('inventory'), await b('inventory'));
        assert.equal((await a('read'))[0].body, '수정');
        assert.equal((await a('dates'))[0].planned_start, '2026-12-12');
      }
    );
  test('legacy recovery separates identical titles by project and linked records despite opposite local IDs', async (t) => {
    const [a, b] = await setup(t);
    await a('seed', { title: 'A', project: 'one' });
    await b('seed', { title: 'B', project: 'two' });
    const id = await approve(a, b);
    await settled(b, a);
    await legacyDisconnect(a, b, id);
    for (const peer of [a, b]) await peer('sameTitles');
    const original = await a('inventory');
    const links = [
      { project: 'one', body: 'A', path: 'A.txt' },
      { project: 'two', body: 'B', path: 'B.txt' },
    ];
    for (const peer of [a, b]) assert.deepEqual(await peer('projectLinks'), links);
    await approve(a, b);
    await settled(b, a, b);
    for (const peer of [a, b]) {
      assert.deepEqual(await peer('inventory'), original);
      assert.deepEqual(await peer('projectLinks'), links);
    }
  });
  test('new projects created independently during an old disconnect do not inherit matching numeric IDs', async (t) => {
    const [a, b] = await setup(t);
    await a('seed', { title: 'S', project: 'shared' });
    const id = await approve(a, b);
    await settled(b, a);
    await legacyDisconnect(a, b, id);
    await a('seed', { title: 'A', project: 'one' });
    await b('seed', { title: 'B', project: 'two' });
    await approve(a, b);
    await settled(b, a, b);
    for (const peer of [a, b]) {
      assert.equal((await peer('inventory')).counts.schedules, 6);
      assert.deepEqual(
        (await peer('projectLinks')).map((x) => [x.project, x.body]),
        [
          ['one', 'A'],
          ['shared', 'S'],
          ['two', 'B'],
        ]
      );
    }
  });
  test('two identical unlinked schedules stay two after a legacy rejoin', async (t) => {
    const [a, b] = await setup(t);
    await a('skipIds', ['schedules']);
    await a('seed', { title: 'A', project: 'VnV' });
    await a('addTwins');
    const id = await approve(a, b);
    await settled(b, a);
    await legacyDisconnect(a, b, id);
    await approve(a, b);
    await settled(b, a, b);
    for (const peer of [a, b])
      assert.equal((await peer('dates')).filter((x) => x.title === '반복').length, 2);
  });
  test('recovered legacy schedules with real differences require one choice and keep the linked report', async (t) => {
    const [a, b] = await setup(t);
    await a('skipIds', ['schedules']);
    await a('seed', { title: 'A', project: 'VnV' });
    const id = await approve(a, b);
    await settled(b, a);
    await legacyDisconnect(a, b, id);
    await b('move', '2026-12-10');
    const next = await approve(a, b);
    const [d] = (await poll(b)).devices;
    assert.deepEqual(
      d.conflicts?.map((c) => c.title),
      ['일정']
    );
    assert.equal((await b('inventory')).counts.schedules, 2);
    await b('resolve', { id: next, answers: { [d.conflicts[0].token]: 'local' } });
    await settled(a, b);
    assert.equal((await a('dates'))[0].planned_start, '2026-12-10');
    assert.deepEqual(await b('inventory'), await a('inventory'));
    assert.equal((await a('inventory')).counts.reports, 1);
  });
  test('identical schedule saves and daily entries converge to the original across reconnect and a third PC', async (t) => {
    const [a, b, c] = await setup(t);
    await a('seed', { title: 'A', project: 'VnV' });
    const id = await approve(a, b);
    await settled(b, a);
    await a('detach', id);
    const date = '2026-12-12',
      early = '2026-12-16 12:10:00',
      late = '2026-12-16 12:11:00';
    await a('saveDate', [date, late]);
    await b('saveDate', [date, early]);
    await a('report', ['A2', '완료', late]);
    await b('report', ['A2', '완료', early]);
    await approve(a, b);
    await settled(b, a, b);
    await approve(b, c);
    await settled(c, b, a, c);
    for (const peer of [a, b, c]) {
      assert.deepEqual(await peer('savedDate'), { planned_start: date, updated_at: early });
      assert.deepEqual(await peer('bodies', 'A2'), ['완료']);
      const sources = await peer('sources', 'A2');
      assert.equal(sources.length, 1);
      assert.equal(sources[0].machine.hostname, 'LAB-b');
    }
    await a('saveDate', ['2026-12-11', early]);
    await c('saveDate', ['2026-12-11', late]);
    await settled(c, b, a, c);
    assert.deepEqual(await c('savedDate'), { planned_start: '2026-12-11', updated_at: early });
    await c('saveDate', ['2026-12-09', '2026-12-16 13:00:00']);
    await settled(b, a, c);
    assert.equal((await a('savedDate')).planned_start, '2026-12-09');
  });
  test('equal edits retain the original sequence without dropping intentional repeated lines', async (t) => {
    const [a, b] = await setup(t);
    await a('seed', { title: 'A', project: 'one' });
    await approve(a, b);
    await settled(b, a);
    for (const peer of [b, a]) await peer('writeEntry', ['A', 'A', true]);
    await settled(a, b, a);
    for (const peer of [a, b]) {
      const sources = await peer('sources', 'A');
      assert.deepEqual(
        sources.map((x) => x.text),
        ['A', 'A']
      );
      assert.deepEqual(await peer('bodies', 'A'), await a('bodies', 'A'));
    }
    await b('writeEntry', ['A', '다른 내용', true]);
    await settled(a, b);
    assert.deepEqual(
      (await a('sources', 'A')).map((x) => x.text),
      ['A', 'A', '다른 내용']
    );
  });
  test('a report duplicated by 0.2.22 has one editable original and does not return after correction', async (t) => {
    const [a, b] = await setup(t);
    await a('seed', { title: 'A', project: 'one' });
    await approve(a, b);
    await settled(b, a);
    await a('oldDuplicate', 'A');
    await settled(b, a);
    for (const peer of [a, b]) {
      const sources = await peer('sources', 'A');
      assert.equal(sources.length, 1);
      assert.equal(sources[0].machine.hostname, 'VNV-WIN');
    }
    await b('writeEntry', ['A', '정정']);
    await settled(a, b);
    assert.deepEqual(await a('bodies', 'A'), ['정정']);
    assert.equal((await a('sources', 'A')).length, 1);
  });
  test('different corrections to the same recorded entry require a choice', async (t) => {
    const [a, b] = await setup(t);
    await a('seed', { title: 'A', project: 'one' });
    await approve(a, b);
    await settled(b, a);
    await a('writeEntry', ['A', '정정 A']);
    await b('writeEntry', ['A', '정정 B']);
    const [d] = (await poll(b)).devices;
    assert.deepEqual(
      d.conflicts?.map((c) => c.title),
      ['리포트']
    );
    assert.deepEqual(await b('bodies', 'A'), ['정정 B']);
    await b('resolve', { id: d.id, answers: { [d.conflicts[0].token]: 'remote' } });
    await settled(a, b);
    assert.deepEqual(await b('bodies', 'A'), ['정정 A']);
  });
  test('reconnecting preserves both versions of incompatible schedule dates until the owner chooses', async (t) => {
    const [a, b] = await setup(t);
    await a('seed', { title: 'A', project: 'one' });
    const id = await approve(a, b);
    await settled(b, a);
    await a('detach', id);
    await a('move', '2026-12-08');
    await b('move', '2026-12-09');
    const next = await approve(b, a);
    const conflict = (await poll(a)).devices[0];
    assert.deepEqual(
      conflict.conflicts.map((c) => c.title),
      ['일정']
    );
    assert.equal((await a('dates'))[0].planned_start, '2026-12-08');
    assert.equal((await b('dates'))[0].planned_start, '2026-12-09');
    await a('resolve', { id: next, answers: { [conflict.conflicts[0].token]: 'local' } });
    await settled(a, b, a);
    assert.deepEqual(await a('dates'), await b('dates'));
    assert.equal((await b('dates'))[0].planned_start, '2026-12-08');
  });
  test('old approved group upgrades in place and re-pairs after a missed disconnect', async (t) => {
    const [a, b] = await setup(t);
    await a('seed', { title: 'A', project: 'one' });
    const id = await approve(a, b);
    await settled(b, a);
    for (const p of [a, b]) {
      await p('legacyGroup');
      await p.stop();
      await p.restart();
    }
    await settled(a, b);
    assert.equal((await b('info')).personal.devices[0].id, id);
    await b.stop();
    assert.equal((await a('forget', id)).offline, true);
    await a('move', '2026-12-10');
    await b.restart();
    await approve(a, b);
    await settled(a, b, a);
    assert.deepEqual(await b('dates'), await a('dates'));
    assert.equal((await b('info')).personal.devices.length, 1);
  });
  test('an offline directory cannot re-admit a removed PC, a fresh code can', async (t) => {
    const [a, b, c] = await setup(t);
    await approve(a, b);
    await settled(b, a);
    const id = await approve(b, c);
    await settled(c, b, a, c);
    await a.stop();
    await b('detach', id);
    await a.restart();
    await settled(b, a, b);
    for (const p of [a, b]) assert.equal((await p('info')).personal.devices.length, 1);
    assert.equal((await c('info')).personal.devices.length, 0);
    await approve(a, c);
    await settled(c, b, a, c, b);
    for (const p of [a, b, c]) assert.equal((await p('info')).personal.devices.length, 2);
    await a.stop();
    await b('seed', { title: 'B', project: 'two' });
    await settled(c);
    assert.deepEqual(await c('read'), await b('read'));
  });
}
