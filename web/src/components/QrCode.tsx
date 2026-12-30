import { createMemo, Show } from 'solid-js';
import { encodeQr, qrPath } from '../client/qr.ts';

/** The standard asks for four empty places on each side. */
const QUIET = 4;

/** Always dark on light, also in the dark theme: many cameras do not read the opposite. */
export function QrCode(props: {
  text: string;
  /** For a screen reader: what the code is for, and what to use instead. */
  label: string;
}) {
  const code = createMemo(() => encodeQr(props.text));
  return (
    <Show
      when={code()}
      fallback={
        <p>This is too long for a QR code. Use the text on this page.</p>
      }
    >
      {(rows) => {
        const size = () => rows().length + 2 * QUIET;
        return (
          <svg
            class='qr'
            role='img'
            aria-label={props.label}
            viewBox={`0 0 ${size()} ${size()}`}
            shape-rendering='crispEdges'
          >
            <path d={qrPath(rows(), QUIET)} />
          </svg>
        );
      }}
    </Show>
  );
}
