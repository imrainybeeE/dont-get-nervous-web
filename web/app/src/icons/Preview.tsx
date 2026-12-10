import { icons } from "./Icons.tsx";
import "./Preview.css";

export function IconsPreview() {
  return <main className="dgn-icons-preview desk">
    <header><h1>Icon set</h1><p>Shared line icons · workspace size</p></header>
    <ul>{Object.entries(icons).map(([name, Icon]) => <li key={name}><Icon /><span>{name}</span></li>)}</ul>
  </main>;
}
