// File references from another machine cannot be opened on this PC.
export function originals(panel, id, missing, reload) {
  panel.replaceChildren();
  const hint = document.createElement('p');
  hint.textContent =
    '원본이 필요한 첨부가 있습니다. 보관할 파일을 직접 선택하세요. 지정한 원본은 이 PC에 저장됩니다.';
  panel.append(hint);
  for (const item of missing) {
    const line = document.createElement('label'),
      input = document.createElement('input');
    line.textContent =
      (item.report ? '리포트 #' + item.report : '업무 요청 #' + item.task) + ' · ' + item.name;
    input.type = 'file';
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      if (file.size > attachmentLimit.bytes) {
        input.value = '';
        hint.textContent = attachmentLimit.message;
        return;
      }
      if (!confirm(item.name + '의 보관 원본으로 ' + file.name + ' 파일을 저장할까요?')) return;
      input.disabled = true;
      try {
        const form = new FormData();
        form.append('file', file);
        const res = await fetch('/api/work/projects/' + id + '/originals/' + item.key, {
          method: 'POST',
          body: form,
        });
        if (!res.ok)
          throw Error(
            (await res.json().catch(() => ({}))).error ||
              '파일 크기와 원본을 확인하세요. 파일당 최대 100MB입니다.'
          );
        await reload();
      } catch (e) {
        hint.textContent = e.message;
        input.disabled = false;
      }
    };
    line.append(input);
    panel.append(line);
  }
}
