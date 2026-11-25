import { startGame } from './game.js';

const canvas = document.getElementById('game');

startGame(canvas).catch((error) => {
  console.error(error);
  const menu = document.getElementById('menu');
  if (menu) {
    menu.querySelector('.hint').textContent = 'Error al iniciar: ' + error.message;
  }
});
