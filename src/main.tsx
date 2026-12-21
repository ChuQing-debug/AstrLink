import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { initStores } from "@/stores";
import { installNativeContextMenuBlocker } from "@/lib/native-context-menu";

// 服务层事件 → store 接线（幂等），须在应用挂载前完成
initStores();

// 全局禁用 WebView2 原生右键菜单：只允许应用内 shadcn context-menu 弹出
installNativeContextMenuBlocker(document);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
