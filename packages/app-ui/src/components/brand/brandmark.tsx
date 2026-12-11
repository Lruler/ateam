import ateamMarkUrl from "./ateam-mark.png";

export function Brandmark({ className }: { className?: string }): JSX.Element {
  return <img src={ateamMarkUrl} data-brandmark alt="" className={className} />;
}
