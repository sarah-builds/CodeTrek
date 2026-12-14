// client/src/data/demoQuestions.js

const DEMO_QUESTIONS_BY_REPO = {
  'expressjs/express': [
    'What is the main entry point of Express and how is an app initialized?',
    'How does Express route matching and middleware dispatch work?',
    'Where are req and res prototypes extended?',
    'How does Express handle errors in middleware chains?',
  ],
  'axios/axios': [
    'How does Axios create an instance and dispatch a request?',
    'Where are request and response interceptors executed?',
    'How does Axios select between xhr and http adapters?',
  ],
  'lodash/lodash': [
    'How are modular utility functions structured and exported?',
    'How does debounce or throttle manage timers internally?',
    'Where are deep cloning and equality helpers implemented?',
  ],
};

const DEFAULT_DEMO_QUESTIONS = [
  'What is the main entry point of this repository?',
  'How are core modules and dependencies structured?',
  'Where is error handling or validation implemented?',
];

export function getSuggestedQuestionsForRepo(owner, name) {
  if (!owner || !name) return DEFAULT_DEMO_QUESTIONS;
  const key = `${String(owner).toLowerCase()}/${String(name).toLowerCase()}`;
  return DEMO_QUESTIONS_BY_REPO[key] || DEFAULT_DEMO_QUESTIONS;
}
