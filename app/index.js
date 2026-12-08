import "./background"; // first: background launches need the sync entry points before anything else (#114)
import { registerRootComponent } from "expo";
import App from "./App";

registerRootComponent(App);
