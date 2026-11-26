// jest.config.js in server directory
module.exports = {
  // Exclude integration test files from the default "npm test" run
  testPathIgnorePatterns: [
    "/integration.test.js"
  ],

};
