importScripts('/reader/sql-wasm.js');
let db;
onmessage = async ({ data }) => {
  try {
    if (data.file) {
      const SQL = await initSqlJs({ locateFile: () => '/reader/sql-wasm.wasm' });
      db = new SQL.Database(new Uint8Array(await data.file.arrayBuffer()));
      db.run('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
      if (
        db.exec(
          "SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('project','attachments','participants')"
        )[0].values[0][0] !== 3
      )
        throw Error();
      const [[format, snapshot]] = db.exec('SELECT format,snapshot FROM project LIMIT 1')[0].values;
      if (format !== 'aletheia-project-v2') throw Error();
      const record = JSON.parse(snapshot);
      if (record.format !== format) throw Error();
      postMessage({ record });
    } else {
      const [[name, hash, bytes]] = db.exec(
        'SELECT filename,sha256,content FROM attachments WHERE source_id=? AND id=?',
        [data.source, data.id]
      )[0].values;
      const sum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
        b.toString(16).padStart(2, '0')
      ).join('');
      if (sum !== hash) throw Error();
      postMessage({ name, bytes }, [bytes.buffer]);
    }
  } catch {
    postMessage({
      error: data.file
        ? '회사 DB를 열지 못했습니다. Aletheia 회사 DB 파일인지 확인하세요.'
        : '첨부 검증에 실패했습니다.',
    });
  }
};
