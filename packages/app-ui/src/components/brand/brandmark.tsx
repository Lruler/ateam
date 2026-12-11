import ateamMarkUrl from "./ateam-mark.png";

export function Brandmark({ className }: { className?: string }): JSX.Element {
  return (
    <img
      src={ateamMarkUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={className}
      data-brandmark
    />
  );
}
