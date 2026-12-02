/** Native ES modules: no transform step. */
export default {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  transform: {},
  globalSetup: '<rootDir>/tests/helpers/global-setup.js',
  globalTeardown: '<rootDir>/tests/helpers/global-teardown.js',
  testTimeout: 30000,
};
