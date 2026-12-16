// client/src/data/demoQuestions.js

const DEMO_QUESTIONS_BY_REPO = {
  'expressjs/express': [
    'How does routing work in Express?',
    'How does middleware run on incoming requests?',
    'How does an Express app start an HTTP server?',
    'Where are req and res prototypes extended?',
  ],

  'axios/axios': [
    'How does Axios create and configure an instance?',
    'How do request and response interceptors work?',
    'How does Axios handle request cancellation and errors?',
  ],

   'abhi01-01/shopie.': [
    'What is the main entry point of this repository?',
    'How are core modules and dependencies structured?',
    'How does user authentication and role-based access work in Shopie?',
    'How does the shopping cart and checkout/payment flow work?',
  ],

  'reduxjs/redux': [
    'How does createStore manage application state?',
    'What happens internally when dispatch is called?',
    'How does Redux middleware work?',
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