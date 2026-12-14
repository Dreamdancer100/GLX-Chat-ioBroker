const path = require('path');
const { tests } = require('@iobroker/testing');

// Startet den Adapter einmal in einer Test-Umgebung
tests.integration(path.join(__dirname, '..'));
