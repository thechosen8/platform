import type { SubmitFunction } from '$app/forms';

/**
 * For `use:enhance` on a form with a password field. With JavaScript on, a refused form is not
 * loaded again, so what was typed stays in its fields; a password must not, as it does not when
 * the page is loaded again with JavaScript off (the server never writes one back).
 */
export const withoutPasswords: SubmitFunction = ({ formElement }) => {
  return async ({ update }) => {
    await update();
    for (const input of formElement.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = '';
  };
};
