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
  require('../src/work/vault')(home).apply();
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
  let interrupt = 0, offsets;
  let pauseFile, releaseFile, polling;
  net.request = async (k, d, body) => {
    if (pauseFile && body.op === 'personal' && body.part === 'file' && body.offset > 0) {
      const reached = pauseFile;
      pauseFile = null;
      await new Promise(resolve => {
        releaseFile = resolve;
        reached();
      });
    }
    if (offsets && body.op === 'personal' && body.part === 'file') {
      offsets.push(body.offset);
      if (body.offset && interrupt > 0) {
        interrupt--;
        throw Object.assign(Error('connection reset'), { code: 'ECONNRESET' });
      }
    }
    return request(k, d, body, ports[d.public_key]);
  };
  const server = net.serve(keys, devices.allowed, devices.handle);
  server.listen(0, ip, () =>
    parentPort.postMessage({ pub: keys.pub, port: server.address().port })
  );
  const reportFor = db.prepare(
    'SELECT r.* FROM reports r JOIN report_schedules rs ON r.id=rs.report_id JOIN schedules s ON s.id=rs.schedule_id WHERE s.title=?'
  );
  const actions = {
    pauseTransfer: async () => {
      const reached = new Promise(resolve => { pauseFile = resolve; });
      polling = devices.personalPoll();
      await Promise.race([reached, polling.then(() => { throw Error('No transfer started'); })]);
    },
    pollRows: async text => {
      polling = Promise.all([polling, devices.personalPoll()]);
      for (let i = 0; i < 300; i++) {
        if (reportFor.get('A')?.body === text) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw Error('Report was delayed by file transfer');
    },
    transferState: () => require('../src/projects/personalTransfers').reports(),
    releaseTransfer: async () => {
      releaseFile();
      await polling;
    },
    interrupt: count => { offsets = []; interrupt = count; },
    offsets: () => offsets,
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
    checkpoint: () => require('../src/work/vault')(home).create(db).id,
    stage: (id) => require('../src/work/vault')(home).stage(id),
    backups: () => require('../src/work/vault')().list().items.length,
    clearHashes: () => db.prepare('DELETE FROM personal_file_hashes').run(),
    attachDaily: title => {
      const file = pc + '-offline.txt';
      fs.writeFileSync(path.join(home, 'uploads', file), pc);
      db.prepare("INSERT INTO attachments(report_id,kind,path,display_name,size_bytes) VALUES(?,'upload',?,'검토.txt',1)")
        .run(reportFor.get(title).id, file);
    },
    dailyFiles: title => db.prepare('SELECT path,display_name FROM attachments WHERE report_id=? ORDER BY path')
      .all(reportFor.get(title).id)
      .map(row => [row.display_name, fs.readFileSync(path.join(home, 'uploads', row.path), 'utf8')]),
    deleteAttachment: () => db.prepare("DELETE FROM attachments WHERE path='A.txt'").run(),
    uploadSize: () => fs.statSync(path.join(home, 'uploads', 'A.txt')).size,
    uploadExists: () => fs.existsSync(path.join(home, 'uploads', 'A.txt')),
    deleteUpload: () => fs.unlinkSync(path.join(home, 'uploads', 'A.txt')),
    corruptUpload: () =>
      fs.writeFileSync(path.join(home, 'uploads', 'A.txt'), Buffer.alloc(1100000, 'Z')),
    uploadByte: () => fs.readFileSync(path.join(home, 'uploads', 'A.txt'))[0],
    diverge: (date) => {
      // Simulate copies restored with the same vector clock and different data.
      const data = require('../src/projects/personalRows');
      const slot = personal.saved().slot;
      const before = data.scan(slot);
      db.prepare("UPDATE schedules SET planned_start=? WHERE title='A'").run(date);
      for (const x of data.scan(slot).values())
        data.save({ ...x, clock: before.get(x.entity).clock });
    },
    failNextCommit: () => {
      const group = require('../src/projects/personalGroup');
      const learn = group.learn;
      group.learn = () => {
        group.learn = learn;
        throw Error('synthetic commit failure');
      };
    },
    failNextBackup: () => {
      const original = db.prepare;
      db.prepare = function (sql) {
        if (sql.startsWith('VACUUM INTO')) {
          db.prepare = original;
          throw Error('synthetic backup failure');
        }
        return original.call(this, sql);
      };
    },
    notificationFailure: () => {
      require('../src/team/events').record = () => {
        throw Error('synthetic notification failure');
      };
    },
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
    seed: ({ title, project, size = 1100000 }) => {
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
      const bytes = Buffer.alloc(size, title);
      fs.writeFileSync(path.join(home, 'uploads', file), bytes);
      db.prepare(
        "INSERT INTO attachments(report_id,kind,path,display_name,size_bytes) VALUES(?,'upload',?,?,?)"
      ).run(r, file, file, bytes.length);
    },
    connectTasks: ([from, to, lag = 0]) =>
      db
        .prepare(
          `INSERT INTO dependencies
      (pred_type,pred_id,succ_type,succ_id,link_type,relation,lag_days)
      SELECT 'schedule',a.id,'schedule',b.id,'strong','FS',? FROM schedules a,schedules b
      WHERE a.title=? AND b.title=?`
        )
        .run(lag, from, to),
    strongLinks: () =>
      db
        .prepare(
          `SELECT a.title src,b.title dest,d.lag_days lag
      FROM dependencies d LEFT JOIN schedules a ON a.id=d.pred_id LEFT JOIN schedules b ON b.id=d.succ_id
      WHERE d.link_type='strong'`
        )
        .all(),
    clearStrong: () => db.prepare("DELETE FROM dependencies WHERE link_type='strong'").run(),
    removeSecond: () =>
      db.transaction(() => {
        db.prepare(
          "DELETE FROM dependencies WHERE succ_id IN (SELECT id FROM schedules WHERE title='A2')"
        ).run();
        db.prepare("DELETE FROM schedules WHERE title='A2'").run();
      })(),
    move: (date) => db.prepare("UPDATE schedules SET planned_start=? WHERE title='A'").run(date),
    saveDate: ([date, time]) =>
      db
        .prepare("UPDATE schedules SET planned_start=?,updated_at=? WHERE title='A'")
        .run(date, time),
    savedDate: () =>
      db.prepare("SELECT planned_start,updated_at FROM schedules WHERE title='A'").get(),
    restoreLatest: () => {
      const id = db.prepare("SELECT max(id) FROM work_trash WHERE kind='reports'").pluck().get();
      require('../src/work/trash').restore(id);
    },
    annotate: (body) => {
      const report = reportFor.get('A');
      const id = db
        .prepare("INSERT INTO report_comments(report_id,author,body) VALUES(?,'me',?)")
        .run(report.id, body).lastInsertRowid;
      db.prepare("INSERT INTO project_comment_auth VALUES(?,'source','computer')").run(id);
    },
    commentAuth: () => db.prepare('SELECT device FROM project_comment_auth').pluck().all(),
    writeEntry: ([title, text, append = false, index = 0]) => {
      const notes = require('../src/projects/personalReports');
      const report = reportFor.get(title);
      const source = notes.ownerView()(report)?.personalSources?.[index];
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
  async function linkedPair(t) {
    const [a, b] = await setup(t, ['a', 'b']);
    await a('seed', { title: 'A', project: 'VnV' });
    await approve(a, b);
    await settled(b, a, b);
    return [a, b];
  }
  test('a restored PC stays disconnected until a fresh code and keeps its authored entries on reunion', async (t) => {
    const [a, b] = await linkedPair(t);
    const previous = await b('profile');
    const source = await b('sources', 'A');
    const backup = await b('checkpoint');
    await b('forget', (await b('info')).personal.devices[0].id);
    await a('move', '2026-12-12');
    await b('stage', backup);
    await b.stop();
    await b.restart();
    assert.deepEqual(await b('profile'), previous);
    assert.deepEqual((await b('poll')).devices, []);
    assert.equal((await b('savedDate')).planned_start, '2026-12-17');
    await approve(a, b);
    await settled(b, a, b);
    assert.equal((await b('savedDate')).planned_start, '2026-12-12');
    assert.equal((await b('sources', 'A'))[0].key, source[0].key);
    assert.equal((await b('read')).length, 1);
  });
  test('independently creating the same dependency converges to one link and preserves future deletions', async (t) => {
    const [a, b] = await linkedPair(t);
    for (const pc of [a, b]) await pc('connectTasks', ['A', 'A2']);
    await settled(b, a, b);
    for (const pc of [a, b])
      assert.deepEqual(await pc('strongLinks'), [{ src: 'A', dest: 'A2', lag: 0 }]);
    assert.equal((await b('info')).personal.devices[0].syncState, 'matched');
    await a('clearStrong');
    await settled(b, a);
    assert.deepEqual(await b('strongLinks'), []);
  });
  test('the same dependency with different lag values needs an explicit decision', async (t) => {
    const [a, b] = await linkedPair(t);
    await a('connectTasks', ['A', 'A2', 2]);
    await b('connectTasks', ['A', 'A2', 3]);
    const [d] = (await poll(b)).devices;
    const [diff] = d.conflicts;
    assert.equal(diff.context, 'A → A2');
    assert.deepEqual(diff.fields, [{ label: '간격(일)', local: '3', remote: '2' }]);
    await b('resolve', { id: d.id, answers: { [diff.token]: 'remote' } });
    await settled(a, b);
    for (const pc of [a, b])
      assert.deepEqual(await pc('strongLinks'), [{ src: 'A', dest: 'A2', lag: 2 }]);
  });
  test('offline edits cannot form a strong cycle and sync resumes after removing one edge', async (t) => {
    const [a, b] = await linkedPair(t);
    await a('connectTasks', ['A', 'A2']);
    await b('connectTasks', ['A2', 'A']);
    for (const pc of [a, b]) {
      const [d] = (await pc('poll')).devices;
      assert.match(d.error, /순환/);
      assert.equal((await pc('strongLinks')).length, 1);
    }
    await b('clearStrong');
    await settled(b, a, b);
    assert.deepEqual(await b('strongLinks'), [{ src: 'A', dest: 'A2', lag: 0 }]);
  });
  test('concurrent schedule removal and new dependency never leave a dangling endpoint', async (t) => {
    const [a, b] = await linkedPair(t);
    await a('removeSecond');
    await b('connectTasks', ['A', 'A2']);
    for (const pc of [a, b]) assert.match((await pc('poll')).devices[0].error, /삭제/);
    assert.equal((await a('dates')).length, 1);
    assert.equal((await b('dates')).length, 2);
    assert.deepEqual(await a('strongLinks'), []);
    await b('clearStrong');
    await settled(a, b, a);
    assert.equal((await b('dates')).length, 1);
  });
  if (process.env.ALETHEIA_LARGE_FILE_TEST === '1') {
    test('personal sync transfers an exact 100 MiB attachment', async t => {
      const [a, b] = await setup(t, ['a', 'b']);
      const size = 100 * 1024 * 1024;
      await a('seed', { title: 'A', project: 'VnV', size });
      await approve(a, b);
      await settled(b, a, b);
      assert.equal(await b('uploadSize'), size);
    });
  }
  test('reports appear before file completion and later edits sync during a paused transfer', async t => {
    const [a, b] = await setup(t, ['a', 'b']);
    await a('seed', { title: 'A', project: 'VnV' });
    await approve(a, b);
    await b('pauseTransfer');
    assert.deepEqual(await b('bodies', 'A'), ['A']);
    assert.equal(await b('uploadExists'), false);
    const [file] = await b('transferState');
    assert.equal(file.percent, Math.floor(100 * 1048576 / 1100000));
    const peer = (await b('info')).personal.devices[0];
    assert.equal(peer.syncState, 'transferring');
    assert.equal(peer.percent, file.percent);
    await a('edit', ['A', 'new text']);
    // A second poll may wait for the file, but its row phase must finish.
    await b('pollRows', 'new text');
    assert.deepEqual(await b('bodies', 'A'), ['new text']);
    assert.equal(await b('uploadExists'), false);
    await b('releaseTransfer');
    assert.deepEqual(await b('transferState'), []);
    assert.equal((await b('read'))[0].body, 'new text');
  });
  test('a failed first file transfer preserves the report and retries after restart', async t => {
    const [a, b] = await setup(t, ['a', 'b']);
    await a('seed', { title: 'A', project: 'VnV' });
    await approve(a, b);
    await b('interrupt', 2);
    assert.equal((await b('poll')).devices[0].syncState, 'error');
    assert.deepEqual(await b('bodies', 'A'), ['A']);
    assert.equal((await b('transferState'))[0].waiting, true);
    assert.equal(await b('uploadExists'), false);
    await b.restart();
    assert.equal((await b('transferState'))[0].waiting, true);
    await settled(b, a, b);
    assert.deepEqual(await b('transferState'), []);
    assert.equal((await b('read'))[0].body, 'A');
  });
  test('removing a pending attachment prevents a late block from recreating it', async t => {
    const [a, b] = await setup(t, ['a', 'b']);
    await a('seed', { title: 'A', project: 'VnV' });
    await approve(a, b);
    await b('pauseTransfer');
    await b('deleteAttachment');
    await b('releaseTransfer');
    assert.equal(await b('uploadExists'), false);
    assert.deepEqual(await b('transferState'), []);
    await settled(a, b);
    assert.equal((await a('inventory')).counts.attachments, 0);
  });
  test('a broken transfer retries only the interrupted block and never publishes incomplete bytes', async (t) => {
    const [a, b] = await linkedPair(t);
    await b('deleteUpload');
    await b('interrupt', 2);
    assert.equal((await b('poll')).devices[0].syncState, 'error');
    assert.deepEqual(await b('offsets'), [0, 1048576, 1048576]);
    assert.equal(await b('uploadExists'), false);
    await b('interrupt', 1);
    await settled(b, a);
    assert.deepEqual(await b('offsets'), [0, 1048576, 1048576]);
    assert.deepEqual(await b('read'), await a('read'));
  });
  test('three offline daily reports and same-named different files converge after staggered restarts', async (t) => {
    const [a, b, c] = await setup(t);
    await a('seed', { title: 'A', project: 'VnV' });
    await approve(a, b);
    await settled(b, a);
    await approve(b, c);
    await settled(c, b, a, c, b);
    // No polling between local writes. All three independently create the
    // first daily report for the same schedule and attach different bytes.
    for (const [peer, text, stamp] of [
      [a, '세 번째', '2026-12-17 05:00:00'],
      [b, '첫 번째', '2026-12-16 14:00:00'],
      [c, '두 번째', '2026-12-16 19:00:00'],
    ]) {
      await peer('report', ['A2', text, stamp]);
      await peer('attachDaily', 'A2');
    }
    await c.stop();
    await a('move', '2026-12-13');
    await settled(b, a, b);
    await c.restart();
    await b.stop();
    await settled(c, a, c);
    await b.restart();
    await settled(b, c, a, b, c, a);
    for (const peer of [a, b, c]) {
      assert.equal((await peer('savedDate')).planned_start, '2026-12-13');
      assert.equal((await peer('bodies', 'A2')).length, 1);
      assert.deepEqual((await peer('sources', 'A2')).map(item => item.text), ['첫 번째', '두 번째', '세 번째']);
      assert.deepEqual(await peer('dailyFiles', 'A2'), ['a', 'b', 'c'].map(value => ['검토.txt', value]));
      assert.ok((await peer('info')).personal.devices.every(d => d.syncState === 'matched'));
    }
  });
  test('a receiver distinguishes an outstanding local change, agreement and offline state', async (t) => {
    const [a, b] = await linkedPair(t);
    assert.equal((await a('info')).personal.devices[0].syncState, 'matched');
    await a('move', '2026-12-04');
    assert.notEqual((await a('info')).personal.devices[0].syncState, 'matched');
    const pending = (await poll(a)).devices[0];
    assert.equal(pending.syncState, 'pending');
    await settled(b, a);
    const synced = (await a('info')).personal.devices[0];
    assert.equal(synced.syncState, 'matched');
    assert.ok(synced.matchedAt);
    await b.stop();
    const offline = (await poll(a)).devices[0];
    assert.equal(offline.syncState, 'offline');
    assert.equal(offline.matchedAt, synced.matchedAt);
  });
  test('restore a missing verified upload even with a warm cache and after restarting', async (t) => {
    const [a, b] = await linkedPair(t);
    for (const restart of [false, true]) {
      await b('deleteUpload');
      if (restart) {
        await b.stop();
        await b.restart();
      }
      const peer = (await poll(b)).devices[0];
      assert.equal((await b('read')).length, 1);
      assert.equal(peer.syncState, 'matched');
      assert.equal(peer.repaired, 1);
    }
    await b('corruptUpload');
    const d = (await b('poll')).devices[0];
    assert.equal(d.syncState, 'error');
    assert.match(d.error, /첨부파일/);
    assert.equal(await b('uploadByte'), 90);
    assert.equal(await a('uploadByte'), 65);
  });
  test('repair rejects a mismatched source and keeps both PCs untouched', async (t) => {
    const [a, b] = await linkedPair(t);
    await b('deleteUpload');
    await a('clearHashes');
    await a('corruptUpload');
    const [d] = (await b('poll')).devices;
    assert.equal(d.syncState, 'error');
    assert.match(d.error, /첨부파일/);
    assert.equal(await b('uploadExists'), false);
    assert.equal(await a('uploadByte'), 90);
  });
  test('a local attachment deletion wins over an older copy without leaving an orphan file', async (t) => {
    const [a, b] = await linkedPair(t);
    await b('deleteAttachment');
    await b('deleteUpload');
    await settled(b, a, b);
    assert.equal(await b('uploadExists'), false);
    assert.equal((await a('inventory')).counts.attachments, 0);
    assert.equal((await b('inventory')).counts.attachments, 0);
  });
  test('a changed report invalidates the previous choice and shows the full new text', async (t) => {
    const [a, b] = await linkedPair(t);
    const prefix = '같은 내용 '.repeat(150);
    await a('writeEntry', ['A', prefix + '수정 1']);
    await b('writeEntry', ['A', prefix + '수정 2']);
    const [d] = (await poll(b)).devices;
    const old = d.conflicts[0];
    const before = await b('backups');
    await a('writeEntry', ['A', prefix + '수정 3']);
    await b('resolve', { id: d.id, answers: { [old.token]: 'remote' } });
    const [fresh] = (await b('info')).personal.devices[0].conflicts;
    assert.notEqual(fresh.token, old.token);
    assert.equal(fresh.context, '2026-12-17 · A');
    assert.deepEqual(fresh.fields, [
      { label: '내용', local: prefix + '수정 2', remote: prefix + '수정 3' },
    ]);
    assert.equal(await b('backups'), before);
    assert.deepEqual(await b('bodies', 'A'), [prefix + '수정 2']);
    await assert.rejects(b('resolve', { id: d.id, answers: { [old.token]: 'remote' } }), /변경/);
  });
  test('a failed transaction discards the staged upload and retries cleanly', async (t) => {
    const [a, b] = await setup(t, ['a', 'b']);
    await a('seed', { title: 'A', project: 'VnV' });
    await approve(a, b);
    await b('failNextCommit');
    assert.match((await b('poll')).devices[0].error, /commit failure/);
    assert.equal(await b('uploadExists'), false);
    assert.deepEqual(await b('read'), []);
    await settled(b, a);
    assert.equal((await b('read')).length, 1);
  });
  test('a failed decision backup blocks the change until the owner chooses again', async (t) => {
    const [a, b] = await linkedPair(t);
    await a('move', '2026-12-08');
    await b('move', '2026-12-09');
    const [d] = (await poll(b)).devices;
    await b('failNextBackup');
    await b('resolve', { id: d.id, answers: { [d.conflicts[0].token]: 'remote' } });
    assert.match((await b('info')).personal.devices[0].error, /백업/);
    assert.equal((await poll(b)).devices[0].syncState, 'conflict');
    assert.equal((await b('savedDate')).planned_start, '2026-12-09');
  });
  test('post-commit notification errors never roll back a published attachment', async (t) => {
    const [a, b] = await setup(t, ['a', 'b']);
    await a('seed', { title: 'A', project: 'VnV' });
    await approve(a, b);
    await b('notificationFailure');
    await b('poll');
    assert.equal((await b('read')).length, 1);
  });
  test('divergent restored copies with identical clocks require a field-level decision and backup', async (t) => {
    const [a, b] = await linkedPair(t);
    await a('diverge', '2026-12-12');
    const d = (await poll(b)).devices[0];
    assert.equal(d.syncState, 'conflict');
    const [c] = d.conflicts;
    assert.equal(c.context, 'A');
    assert.deepEqual(c.fields, [{ label: '시작일', local: '2026-12-17', remote: '2026-12-12' }]);
    const count = await b('backups');
    await b('resolve', { id: d.id, answers: { [c.token]: 'remote' } });
    await settled(a, b);
    assert.equal(await b('backups'), count + 1);
    assert.deepEqual(await a('dates'), await b('dates'));
    assert.equal((await b('savedDate')).planned_start, '2026-12-12');
  });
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
  const texts = async (pc) => ((await pc('sources', 'A')) || []).map((x) => x.text);
  test('offline correction and independent addition both survive without a choice', async (t) => {
    const [a, b] = await linkedPair(t);
    await a('writeEntry', ['A', '정정']);
    await b('writeEntry', ['A', '추가', true]);
    await settled(b, a, b);
    for (const pc of [a, b]) assert.deepEqual(await texts(pc), ['정정', '추가']);
  });
  test('offline deletion of an entry survives a restart and additions from a third PC', async (t) => {
    const [a, b, c] = await setup(t);
    await a('seed', { title: 'A', project: 'VnV' });
    await approve(a, b);
    await settled(b, a);
    await approve(a, c);
    await settled(c, a, b, c);
    await a('writeEntry', ['A', '']);
    await b('writeEntry', ['A', '추가 B', true]);
    await c('writeEntry', ['A', '추가 C', true]);
    await a.stop();
    await a.restart();
    await settled(a, b, c, a, b);
    for (const pc of [a, b, c]) {
      assert.deepEqual((await texts(pc)).sort(), ['추가 B', '추가 C']);
      assert.doesNotMatch((await pc('bodies', 'A'))[0], /A/);
    }
  });
  test('choosing between two conflicting corrections keeps both independent additions', async (t) => {
    const [a, b] = await linkedPair(t);
    for (const [pc, name] of [
      [a, '갑'],
      [b, '을'],
    ]) {
      await pc('writeEntry', ['A', name]);
      await pc('writeEntry', ['A', '추가 ' + name, true]);
    }
    const [d] = (await poll(b)).devices;
    assert.equal(d.conflicts.length, 1);
    const [conflict] = d.conflicts;
    assert.deepEqual(conflict.fields, [{ label: '내용', local: '을', remote: '갑' }]);
    await b('resolve', { id: d.id, answers: { [conflict.token]: 'remote' } });
    await settled(a, b);
    for (const pc of [a, b])
      assert.deepEqual((await texts(pc)).sort(), ['갑', '추가 갑', '추가 을']);
  });
  test('a deleted entry and a competing correction require a choice, without losing the next entry', async (t) => {
    const [a, b] = await linkedPair(t);
    await a('writeEntry', ['A', '']);
    await b('writeEntry', ['A', '바뀜']);
    await b('writeEntry', ['A', '독립 기록', true]);
    const [d] = (await poll(a)).devices;
    assert.equal(d.syncState, 'conflict');
    const [c] = d.conflicts;
    assert.equal(c.fields[0].local, '삭제됨');
    await a('resolve', { id: d.id, answers: { [c.token]: 'local' } });
    await settled(b, a);
    for (const pc of [a, b]) assert.deepEqual(await texts(pc), ['독립 기록']);
  });
  for (const side of ['local', 'remote'])
    test(
      'keeping a report edited during deletion also keeps its links, files and comments · ' + side,
      async (t) => {
        const [a, b] = await linkedPair(t);
        await a('annotate', '기존 댓글');
        await settled(b, a);
        await a('remove', 'A');
        await b('writeEntry', ['A', '원본 유지']);
        const receiver = side === 'local' ? b : a;
        const [d] = (await poll(receiver)).devices;
        assert.equal(d.conflicts.length, 1);
        await receiver('resolve', { id: d.id, answers: { [d.conflicts[0].token]: side } });
        await settled(a, b, a);
        for (const pc of [a, b]) {
          assert.deepEqual(await pc('bodies', 'A'), ['원본 유지']);
          assert.equal((await pc('read'))[0].file, 'A.txt');
          assert.deepEqual(await pc('commentAuth'), ['computer']);
          assert.equal((await pc('inventory')).counts.report_comments, 1);
        }
      }
    );
  test('a new comment on a deleted report prompts again if it changes before confirmation', async (t) => {
    const [a, b] = await linkedPair(t);
    await a('remove', 'A');
    await b('annotate', '새 댓글');
    const [d] = (await poll(a)).devices;
    assert.equal(d.syncState, 'conflict');
    const old = d.conflicts[0].token;
    await b('annotate', '추가 댓글');
    await a('resolve', { id: d.id, answers: { [old]: 'local' } });
    const [fresh] = (await poll(a)).devices;
    assert.notEqual(fresh.conflicts[0].token, old);
    await a('resolve', { id: d.id, answers: { [fresh.conflicts[0].token]: 'local' } });
    await settled(b, a, b);
    for (const pc of [a, b]) {
      const { counts, check } = await pc('inventory');
      assert.equal(counts.reports, 0);
      assert.equal(counts.report_comments, 0);
      assert.deepEqual(await pc('commentAuth'), []);
      assert.deepEqual(check, []);
    }
  });
  test('the receiving PC can restore a synchronized deletion including the original work and comment links', async (t) => {
    const [a, b] = await linkedPair(t);
    await b('annotate', '원본');
    await settled(a, b);
    const original = (await b('sources', 'A'))[0];
    await a('remove', 'A');
    await settled(b, a);
    assert.equal((await b('inventory')).counts.reports, 0);
    await b('restoreLatest');
    await settled(a, b, a);
    for (const pc of [a, b]) {
      assert.equal((await pc('read'))[0].file, 'A.txt');
      assert.equal((await pc('sources', 'A'))[0].key, original.key);
      assert.deepEqual(await pc('commentAuth'), ['computer']);
    }
  });
  test('separate entries can be corrected independently and keep the original author', async (t) => {
    const [a, b] = await linkedPair(t);
    await b('writeEntry', ['A', '두 번째', true]);
    await settled(a, b);
    await a('writeEntry', ['A', '두 번째 수정', false, 1]);
    await b('writeEntry', ['A', '첫 번째 수정']);
    await settled(b, a, b);
    for (const pc of [a, b]) {
      const parts = await pc('sources', 'A');
      assert.deepEqual(
        parts.map((x) => x.text),
        ['첫 번째 수정', '두 번째 수정']
      );
      assert.deepEqual(
        parts.map((x) => x.machine.hostname),
        ['VNV-WIN', 'LAB-b']
      );
    }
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
