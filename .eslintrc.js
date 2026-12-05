module.exports = {
  root: true,
  extends: '@react-native',
  // Generated build output (symlinked library sources) is not our code.
  ignorePatterns: ['ios/build/', 'android/build/', 'node_modules/'],
  overrides: [{files: ['jest.setup.js'], env: {jest: true}}],
};
