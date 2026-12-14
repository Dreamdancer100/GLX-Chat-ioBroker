const path = require('path');
const { tests } = require('@iobroker/testing');

// Prueft package.json und io-package.json
tests.packageFiles(path.join(__dirname, '..'));
