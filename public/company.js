const statusLine = document.querySelector('#reader-status');
const viewer = document.querySelector('#reader');
let worker;
document.querySelector('#company-file').onchange = (event) => {
  const file = event.target.files[0];
  if (!file) return;
  worker?.terminate();
  viewer.srcdoc = '';
  statusLine.textContent = '기록을 확인하고 있습니다…';
  worker = new Worker('/company-worker.js');
  worker.onerror = () => {
    statusLine.textContent = '회사 DB 열람 도구를 시작하지 못했습니다.';
  };
  worker.onmessage = ({ data }) => {
    if (data.error) {
      statusLine.textContent = data.error;
      return;
    }
    if (data.record) {
      try {
        const record = data.record;
        viewer.onload = () => {
          for (const a of viewer.contentDocument.querySelectorAll('a[data-id]'))
            a.onclick = (e) => {
              e.preventDefault();
              worker.postMessage({ source: Number(a.dataset.source), id: Number(a.dataset.id) });
            };
        };
        viewer.srcdoc = page(record, true);
        statusLine.textContent = record.name + ' · 읽기 전용 · 첨부 이름을 누르면 원본을 내려받습니다.';
      } catch {
        statusLine.textContent = '손상된 프로젝트 기록입니다.';
      }
    } else {
      const a = document.createElement('a');
      a.download = data.name;
      a.href = URL.createObjectURL(new Blob([data.bytes]));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
  };
  worker.postMessage({ file });
};
