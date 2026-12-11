import { startGame } from './game.js';

startGame().catch((error) => {
  console.error(error);
  const el = document.getElementById('best-line');
  if (el) el.textContent = 'Error al iniciar: ' + error.message;
});
