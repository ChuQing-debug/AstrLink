import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { initStores } from "@/stores";

// 服务层事件 → store 接线（幂等），须在应用挂载前完成
initStores();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
