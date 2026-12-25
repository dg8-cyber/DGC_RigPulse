import { useConnection, useSignals, useVerdict } from '../shared/rig';

export function App() {
  const { mood, title, text, findings } = useVerdict();
  const { retry } = useConnection();
  const signals = useSignals();
  return (
    <main>
      <h1>{title}</h1>
      <p>{text}</p>
      {mood === 'offline' && <button onClick={retry}>Try Again</button>}
      <ul>
        {findings.map(({ id, title: what, detail }) => (
          <li key={id}>
            <b>{what}</b> {detail}
          </li>
        ))}
      </ul>
      <dl>
        {signals.map(({ id, label, value, note }) => (
          <div key={id}>
            <dt>{label}</dt>
            <dd>
              {value} <small>{note}</small>
            </dd>
          </div>
        ))}
      </dl>
    </main>
  );
}
