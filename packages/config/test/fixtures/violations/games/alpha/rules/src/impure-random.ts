// Violation fixture for T050: a game's rules draw their own randomness.
export const roll = (): number => Math.floor(Math.random() * 6);
export const pick = (): number => Math['random']();
const { random } = Math;
export const again = random;
