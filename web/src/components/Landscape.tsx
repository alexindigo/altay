// The shore with the cabin, only for the first setup. It can stretch; the sun and the cabin keep their proportions.

function Trees(props: { x: number; y: number; count: number; size: number }) {
  return Array.from({ length: props.count }, (_, index) => {
    const x = props.x + index * 9;
    const y = props.y + Math.sin(index / 5) * 6;
    const size = props.size * (0.45 + ((index * 17) % 23) / 26);
    return (
      <use
        href='#fir'
        transform={`translate(${x} ${y.toFixed(2)}) scale(${size.toFixed(3)})`}
      />
    );
  });
}

const ripplePaths = Array.from(
  { length: 55 },
  (_, index) =>
    `M${(index * 83) % 780} ${221 + (index * 31) % 91}h${
      7 + (index * 23) % 76
    }`,
).join('');

export function Landscape() {
  return (
    <div class='scene' aria-hidden='true'>
      <div class='sun' />
      <svg viewBox='0 0 780 320' class='lake' preserveAspectRatio='none'>
        <defs>
          <linearGradient id='water' x2='0' y2='1'>
            <stop stop-color='var(--ice)' />
            <stop offset='1' stop-color='var(--water)' />
          </linearGradient>
          <path
            id='fir'
            d='M0 0v-4h-10l6-11h-4l6-11h-3L0-41l5 15H2l6 11H4l6 11H1v4Z'
          />
          <path
            id='mountain'
            d='M-5 197 104 138l35 5 23-27 29 6 56-48 26 27 27-21 15 4 36-33 22 25 21-9 25 33 27 7 37-43 23 10 34-42 36 50 16 1 37 44 62-55 23 14 21-5 56 45v102H0Z'
          />
        </defs>
        <g transform='translate(780 0) scale(-1 1)'>
          <g fill='var(--snow)' opacity='.58'>
            <path d='M126 50h153l-54-5-14-7-22 5-29-1Z' />
            <path d='M537 42h223l-39-7-22 2-37-15-33 10-19-1Z' />
          </g>
          <use href='#mountain' fill='var(--far)' />
          <path
            fill='var(--slope)'
            d='m247 74 26 27 27-21-26 62-57 35 33-63-22 2zm104-23 22 25 21-9 26 35 27 6-32 52-47-61-25 14 12-24zm189-19 36 50 16 1 37 44-7 54-41-44-16-2-43-45zm151 40 23 14 21-5 56 45v69l-120-83z'
          />
          <path
            fill='var(--snow)'
            d='m209 106 38-32 26 27 27-21 15 4 36-33 22 25 21-9 25 33-28-17-5 15-25-19 7 23-17-23-20 26 1-14-39 24 5-24-27 28-25-26-13 12 6-15zm230 15 44-57 23 10 34-42 36 50 16 1 26 32-40-19 4 14-29-32-7 10-7-30-16 33-18-4-19 24 3-24zm218-19 34-30 23 14 21-5 27 28-32-15-3 9-33-14-11 9 3-11Z'
          />
          <path
            fill='var(--middle)'
            d='m0 178 141-52 30 13 70-6 62 38 90-49 37 16 36-8 29 17 24-26 50 43 116-47 95 9v95H0Z'
          />
          <path
            fill='var(--near)'
            d='m0 175 159-26 63 14 26-4 82 27 44 21 66-18 29 3 54-23 49 8 86-46 122-31v120H0Z'
          />
          <g fill='var(--near)'>
            <Trees x={530} y={186} count={28} size={.67} />
            <Trees x={91} y={176} count={29} size={.55} />
          </g>
          <path fill='url(#water)' d='M0 217h780v103H0Z' />
          <use
            href='#mountain'
            transform='translate(0 294) scale(1 -.35)'
            fill='var(--near)'
            opacity='.28'
          />
          <g stroke='var(--snow)' opacity='.53' stroke-linecap='round'>
            <path d={ripplePaths} />
          </g>
          <g fill='var(--forest)'>
            <path d='M0 192h178l43 18 41 9 59 16 36 4-56 4-67-3L0 267Zm780-28-59 6-70 35-78 19-60 5 27 4 240 4Z' />
            <Trees x={80} y={218} count={13} size={1.4} />
            <Trees x={264} y={229} count={6} size={.86} />
            <Trees x={683} y={211} count={13} size={1.5} />
            <Trees x={556} y={226} count={5} size={.6} />
            <path d='M0 289l115-51 59 15 69 30 118 37H0Zm780-68-75 24-74 47-130 28h279Z' />
            <Trees x={0} y={291} count={25} size={1.3} />
            <Trees x={665} y={284} count={15} size={1.8} />
          </g>
          <g fill='var(--deep)'>
            <path d='m0 245 103 26 83 11 109 38H0Zm780 21-67 17-96 37h163Z' />
            <Trees x={711} y={310} count={9} size={2.75} />
            <Trees x={38} y={316} count={18} size={1.9} />
          </g>
        </g>
      </svg>
      <svg class='cabin' viewBox='186 165 90 56'>
        <path fill='var(--cabin)' d='M196 218v-26l21-20 20 21v27z' />
        <path fill='var(--deep)' d='M237 193h30v27h-30zM245 166h7v14h-7z' />
        <path
          fill='var(--roof)'
          d='m187 195 30-28h32l25 28h-39l-18-19-21 19Z'
        />
        <path
          fill='var(--sun)'
          d='M210 219v-21h12v21zm34-19h7v9h-7zm12 0h7v9h-7z'
        />
      </svg>
    </div>
  );
}
