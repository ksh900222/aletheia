const multer = require('multer');
const limit = require('../public/attachment-limit');

module.exports = function attachmentUpload(storage, multiple = false) {
  // Multer 2.5 treats fileSize as an inclusive maximum.
  const upload = multer({ storage, limits: { fileSize: limit.bytes } });
  const parse = multiple ? upload.array('files', 20) : upload.single('file');
  return (req, res, next) => parse(req, res, error => {
    if (error?.code === 'LIMIT_FILE_SIZE')
      return res.status(413).json({ error: limit.message });
    next(error);
  });
};
