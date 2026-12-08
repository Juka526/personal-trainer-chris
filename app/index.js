import "./background"; // first: background launches (Android; iOS after #120) need the sync entry points (#114)
import { registerRootComponent } from "expo";
import App from "./App";

registerRootComponent(App);
