// Which forms on the page have something that is not saved yet. They share one question before the page is left.
import type { Guard, Navigation } from './navigation.ts';

export function createUnsaved(navigation: Navigation, guard: Guard) {
  const forms = new Set<object>();
  let end = () => {};

  /** Told by each form whenever that changes, and when it goes away. */
  return function formChanged(form: object, has: boolean): void {
    if (has) forms.add(form);
    else if (!forms.delete(form)) return;
    const endBefore = end;
    // First the new one: an open question must not find a moment with nothing to lose, or the page would go.
    end = forms.size ? navigation.protect(() => guard) : () => {};
    endBefore();
  };
}
