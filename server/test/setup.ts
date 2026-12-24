import { getDatabaseUrl } from '../src/config.js';

// Refuse to run tests if TEST_DATABASE_URL is missing or equals DATABASE_URL.
getDatabaseUrl('test');
