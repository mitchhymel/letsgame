import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HostApp } from "./HostApp";
import { PlayerApp } from "./PlayerApp";
import "./styles.css";

const isHost = window.location.pathname.startsWith("/host");
document.body.classList.add(isHost ? "host" : "player");

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isHost ? <HostApp /> : <PlayerApp />}</StrictMode>,
);
