export const QUIZ_OFFER_KEY = "tmw-quiz-offer";
export const QUIZ_QUESTIONS_KEY = "tmw-quiz-questions";
export const QUIZ_COUNTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20];

/** The phone has its own choices, so they also work while the PC is off. */
export const quizOffered = () => localStorage.getItem(QUIZ_OFFER_KEY) !== "false";
export function quizQuestions() {
  const saved = Number(localStorage.getItem(QUIZ_QUESTIONS_KEY));
  return QUIZ_COUNTS.includes(saved) ? saved : 5;
}
