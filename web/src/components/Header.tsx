import type { JSX } from '@solidjs/web';
import { createUniqueId, For, onCleanup } from 'solid-js';
import { firstName } from '../client/format.ts';
import { navigationIcon } from '../client/tabs.ts';
import { type Choice, Dropdown } from './Dropdown.tsx';
import { Icon, type IconName } from './Icon.tsx';
import { Link } from './Link.tsx';
import { Avatar } from './Row.tsx';

const mark = new URL('../ridgeline/altay-128.png', import.meta.url).href;

export function Brand(props: { signedIn?: boolean }) {
  return (
    <span class='brand'>
      {props.signedIn
        ? <img src={mark} alt='' width='128' height='128' />
        : (
          <svg viewBox='0 0 50 42' aria-hidden='true'>
            <path
              fill='currentColor'
              d='M0 37 19 3l8 14 6-10 17 30H39L33 24l-8 13H14l8-13-3-5L9 37Z'
            />
          </svg>
        )}
      {props.signedIn ? 'Altay' : 'altay'}
    </span>
  );
}

export type Tab = {
  to: string;
  text: string;
  icon: IconName;
  current: boolean;
};

export function Header(props: {
  tabs: Tab[];
  person: string;
  /** Links and controls of the account menu. */
  menu: JSX.Element;
}) {
  return (
    <header class='top'>
      <div class='wrap bar'>
        <Brand signedIn />
        <nav aria-label='Main'>
          <For each={props.tabs} keyed={(tab) => tab.to}>
            {(tab) => (
              <Link
                to={tab().to}
                style='tab'
                icon={navigationIcon(tab().icon)}
                current={tab().current}
              >
                {tab().text}
              </Link>
            )}
          </For>
        </nav>
        <Account person={props.person}>{props.menu}</Account>
      </div>
    </header>
  );
}

/** Closes after a choice, with Escape, and when something else is used. */
function Account(props: { person: string; children: JSX.Element }) {
  let menu!: HTMLDetailsElement;
  const summary = () => menu.querySelector('summary');

  function elsewhere(event: Event): void {
    if (!menu.contains(event.target as Node)) menu.open = false;
  }
  function escape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    summary()?.focus();
  }
  document.addEventListener('click', elsewhere);
  document.addEventListener('focusin', elsewhere);
  document.addEventListener('keydown', escape);
  onCleanup(() => {
    document.removeEventListener('click', elsewhere);
    document.removeEventListener('focusin', elsewhere);
    document.removeEventListener('keydown', escape);
  });

  return (
    <details class='account' ref={menu}>
      <summary aria-label={`Account of ${props.person}`}>
        <span class='profile'>
          <Avatar name={props.person} />
          <span class='name'>{firstName(props.person)}</span>
          <Icon name='ridge-down' />
        </span>
      </summary>
      <div
        class='menu'
        onClick={(event) => {
          if ((event.target as Element).closest('a, button')) menu.open = false;
        }}
      >
        {props.children}
      </div>
    </details>
  );
}

export type Theme = 'system' | 'light' | 'dark';

const themes: (Choice & { value: Theme })[] = [
  { value: 'system', text: 'As the system' },
  { value: 'light', text: 'Light' },
  { value: 'dark', text: 'Dark' },
];

export function ThemeChoice(props: {
  current: Theme;
  onChoose(theme: Theme): void;
}) {
  const id = createUniqueId();
  return (
    <div class='field'>
      <label for={id}>Appearance</label>
      <Dropdown
        id={id}
        options={themes}
        value={props.current}
        onChoose={(value) => props.onChoose(value as Theme)}
      />
    </div>
  );
}
