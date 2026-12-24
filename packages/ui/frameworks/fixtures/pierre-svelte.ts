import "../../../kit/src/styles/tokens.css";
import { mount, unmount } from "svelte";
import App from "./PierreSvelte.svelte";

const app = mount(App, { target: document.querySelector("#app")! });
Object.assign(window, { unmount: () => unmount(app) });
