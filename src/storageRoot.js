// Source installs keep their existing layout. Desktop builds may replace
// their versioned runtime without touching the user's databases and uploads.
const path = require('node:path');
module.exports = path.resolve(process.env.ALETHEIA_HOME || path.join(__dirname, '..'));
