import { greeting } from './greeting.js';

console.log(greeting);
document.body.addEventListener('click', () => {
  import('./wand.js').then(console.log);
  import('./mouse.js').then(console.log);
  import('./bell.js').then(console.log);
});
