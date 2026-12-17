const attachmentLimit = require('../../public/attachment-limit');
// Local owner routes only. Never accept a peer address, file path, author or
// remote project ID from the browser.
const router = require('express').Router();
const model = require('./model');
const { check } = model;
const devices = require('./devices');
const net = require('./transport');
const date = require('../isoDate');
const { chunk } = require('./collaboration');
const { checksum } = require('./capture');
const id = (n) => Number.isSafeInteger(n) && n > 0;
const string = (s) => {
  check(typeof s === 'string');
  return s;
};
function clean(data, uid) {
  const view = net.validate(data);
  check(view.source === uid);
  const categories = new Set();
  view.categories = (data.categories || []).map((c) => {
    check(id(c.id) && !categories.has(c.id));
    categories.add(c.id);
    return {
      id: c.id,
      name: string(c.name),
      description: string(c.description ?? ''),
      color: typeof c.color === 'string' && /^#[a-f0-9]{6}$/i.test(c.color) ? c.color : null,
    };
  });
  view.links = [];
  for (const link of data.links || []) {
    if (!id(link?.id) || typeof link.url !== 'string' || !URL.canParse(link.url)) continue;
    const url = new URL(link.url);
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname) continue;
    view.links.push({
      id: link.id,
      url: url.href,
      title: string(link.title ?? ''),
      description: string(link.description ?? ''),
      tag: string(link.tag ?? ''),
      created_at: string(link.created_at ?? ''),
      category_id: categories.has(link.category_id) ? link.category_id : null,
    });
  }
  const schedules = new Set();
  for (const [i, row] of view.rows.entries()) {
    schedules.add(row.id);
    const { description, performed_start, performed_end } = data.rows[i];
    row.description = string(description ?? '');
    if (categories.size) {
      check(categories.has(data.rows[i].category_id));
      row.category_id = data.rows[i].category_id;
    }
    row.priority = [1, 2, 3].includes(data.rows[i].priority) ? data.rows[i].priority : null;
    check(
      (performed_start == null || date(performed_start)) &&
        (performed_end == null || date(performed_end))
    );
    Object.assign(row, { performed_start, performed_end });
  }
  const valid = (type, key) =>
    type === 'schedule' ? schedules.has(key) : type === 'category' && categories.has(key);
  view.dependencies = (data.dependencies || []).map(
    ({ id: key, pred_type, pred_id, succ_type, succ_id, link_type, relation, lag_days }) => {
      check(
        id(key) &&
          valid(pred_type, pred_id) &&
          valid(succ_type, succ_id) &&
          ['strong', 'weak', 'copy'].includes(link_type) &&
          ['SS', 'FS', 'FF'].includes(relation) &&
          Number.isSafeInteger(lag_days)
      );
      return { id: key, pred_type, pred_id, succ_type, succ_id, link_type, relation, lag_days };
    }
  );
  const reports = new Set();
  view.reports = data.reports.map((r) => {
    check(
      id(r.id) &&
        !reports.has(r.id) &&
        date(r.report_date) &&
        r.schedule_ids.every((n) => schedules.has(n))
    );
    reports.add(r.id);
    return {
      id: r.id,
      report_date: r.report_date,
      body: string(r.body),
      schedule_ids: r.schedule_ids,
      category_ids: (r.category_ids || []).filter((key) => categories.has(key)),
      attachments: r.attachments.map((a) => {
        check(id(a.id));
        return { id: a.id, kind: 'upload', display_name: string(a.display_name) };
      }),
      comments: r.comments.map((c) => {
        check(id(c.id));
        return {
          id: c.id,
          author: string(c.author),
          body: string(c.body),
          created_at: string(c.created_at),
          mine: c.mine === 1,
          acknowledged: c.acknowledged === 1,
        };
      }),
    };
  });
  view.groups = data.groups.map((g) => {
    check(id(g.id) && g.ids.every((n) => reports.has(n)));
    return { id: g.id, name: string(g.name), ids: g.ids };
  });
  return view;
}
function member(fn) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const project = Number(req.params.project),
        source = Number(req.params.source);
      check(id(project) && id(source));
      const peer = model.source(source);
      function verify() {
        model.editable(project);
        const current = model.source(source);
        check(
          current?.project === project &&
            current.code &&
            current.code === peer?.code &&
            current.uid === peer.uid
        );
      }
      verify();
      const request = async (options) => {
        verify();
        const part = await devices.collaboration(peer.code, peer.uid, options).catch(error => {
          verify();
          if (error.message === 'withdrawn') model.update(peer, null, 'withdrawn');
          throw error;
        });
        verify();
        return part;
      };
      await fn(req, res, request, peer);
    } catch (e) {
      const summary = e.message === 'summary',
        withdrawn = e.message === 'withdrawn';
      res.status(summary ? 409 : withdrawn ? 410 : 403).json({
        error: summary ? '일정 요약만 공유 중입니다.' : '연결과 프로젝트 공유 범위를 확인하세요.',
      });
    }
  };
}
async function receive(request, options) {
  const first = await request({ ...options, offset: 0 });
  if (options.part === 'view' && options.known && first.unchanged && options.known === first.revision)
    return null;
  const { size, revision, name } = first;
  const maxSize = options.part === 'file' ? attachmentLimit.bytes : 64 * 1024 * 1024;
  check(
    Number.isSafeInteger(size) && size >= 0 && size <= maxSize && typeof revision === 'string'
  );
  const chunks = [];
  for (let offset = 0; offset < size; offset += chunk) {
    const part = offset === 0 ? first : await request({ ...options, offset });
    check(part.size === size && part.revision === revision && part.name === name);
    const bytes = Buffer.from(string(part.bytes), 'base64');
    check(bytes.length === Math.min(chunk, size - offset));
    chunks.push(bytes);
  }
  return { bytes: Buffer.concat(chunks), revision, name };
}
const base = '/:project/:source';
router.get(
  base,
  member(async (req, res, request, peer) => {
    const result = await receive(request, { part: 'view', known: req.query.known });
    if (!result) return res.json({ unchanged: true });
    check(result.revision === checksum(result.bytes));
    res.json({ ...clean(JSON.parse(result.bytes.toString()), peer.uid), revision: result.revision });
  })
);
router.get(
  base + '/:report/files/:attachment',
  member(async (req, res, request) => {
    const report = Number(req.params.report),
      attachment = Number(req.params.attachment);
    check(id(report) && id(attachment));
    const file = await receive(request, { part: 'file', report, attachment });
    const name =
      string(file.name)
        .replace(/[\\/:\x00-\x1f]/g, '_')
        .slice(0, 240) || 'attachment';
    res
      .attachment(name)
      .type('application/octet-stream')
      .set('X-Content-Type-Options', 'nosniff')
      .send(file.bytes);
  })
);
router.post(
  base + '/:report/comments',
  member(async (req, res, request) => {
    const report = Number(req.params.report);
    const { action, id: commentId, text } = req.body;
    check(id(report) && ['add', 'edit', 'delete'].includes(action));
    const { nonce } = await request({ part: 'comment', report, action: 'challenge' });
    const result = await request({ part: 'comment', report, action, id: commentId, text, nonce });
    check(result.ok === true);
    res.json({ ok: true });
  })
);
module.exports = router;
