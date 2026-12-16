import { $, state, api, listen, msg, view, today } from './base.js';
import { dashboard } from './dashboard.js';
import { admin } from './admin.js';
import { planning } from './planning.js';
import { knowledge } from './knowledge.js';
import { assistant } from './assistant.js';
import { connectors } from './connectors.js';
import { projects, stopProjects } from './projects.js';
import { devices, stopDevices } from './devices.js';
const pages = {
  devices: ['연결 관리', devices],
  projects: ['프로젝트', projects],
  dashboard: ['프로젝트 분석', dashboard],
  planning: ['자원·시나리오', planning],
  knowledge: ['관계·기록', knowledge],
  assistant: ['보고·도우미', assistant],
  connectors: ['외부 연동', connectors],
  admin: ['관리·복원', admin],
};
let epoch = 0;
export async function reload() {
  stopProjects();
  stopDevices();
  const id = ++epoch;
  const key = Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'dashboard';
  document
    .querySelectorAll('nav button')
    .forEach((b) => b.classList.toggle('active', b.dataset.key === key));
  $('h1').textContent = pages[key][0];
  $('#clock').textContent = today + ' · 한국 시간';
  view.innerHTML = '불러오는 중…';
  msg('');
  try {
    const [user, rows, cats, edges, team, extra, holidays, network] = await Promise.all(
      [
        'auth/me',
        'schedules',
        'categories',
        'dependencies',
        'team/merged',
        'work/data',
        'holidays',
        'work/projects',
      ].map((p) => api(p))
    );
    if (id !== epoch) return;
    const all = rows.map((r) => ({
      ...r,
      ...extra.info[r.id],
      person: extra.info[r.id]?.person || '나',
    }));
    Object.assign(state, {
      user,
      network,
      rows: all,
      cats,
      edges,
      team,
      extra,
      holidays: holidays.dates || [],
      reload,
    });
    await pages[key][1]();
  } catch (err) {
    if (id === epoch) view.textContent = err.message;
  }
}
// Keep older bookmarks usable without listing optional tools in the main navigation.
for (const key of ['devices', 'projects', 'dashboard', 'connectors', 'admin']) {
  const [name] = pages[key];
  const btn = document.createElement('button');
  btn.textContent = name;
  btn.dataset.key = key;
  btn.onclick = () => {
    location.hash = key;
  };
  $('#nav').append(btn);
}
listen('#reload', 'click', reload);
window.addEventListener('hashchange', reload);
window.addEventListener('unhandledrejection', (e) => msg(e.reason.message));
reload();
