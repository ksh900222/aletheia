// Shared by the browser, upload handlers and device transfers.
const attachmentLimit = Object.freeze({
  bytes: 100 * 1024 * 1024,
  message: '파일 한 개당 100MB까지 첨부할 수 있습니다.',
});
if (typeof module !== 'undefined') module.exports = attachmentLimit;
