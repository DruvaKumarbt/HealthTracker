module.exports = {
  preset: '@react-native/jest-preset',
  setupFiles: ['<rootDir>/jest.setup.js'],
  // helpers/ holds shared test utilities, not tests
  testPathIgnorePatterns: ['/node_modules/', '/__tests__/helpers/'],
};
