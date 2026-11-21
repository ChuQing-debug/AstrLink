import { Button } from "@/components/ui/button";

// M0 占位骨架：仅验证渲染管线（React18 + Tailwind4 + shadcn/ui）。
// 真实导航与页面布局自 M1 起由 frontend-dev 实现。
const NAV_ITEMS = ["消息", "动态流", "联系人", "实例", "设置"];

function App() {
  return (
    <div className="flex h-screen bg-background text-foreground">
      <nav className="flex w-16 flex-col items-center gap-2 border-r py-4">
        {NAV_ITEMS.map((item) => (
          <Button key={item} variant="ghost" size="sm" className="text-xs">
            {item}
          </Button>
        ))}
      </nav>
      <main className="flex flex-1 flex-col items-center justify-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Astrlink</h1>
        <p className="text-sm text-muted-foreground">
          M0 骨架 · Tauri2 + React18 + TypeScript + Tailwind + shadcn/ui
        </p>
        <Button>管线自检按钮</Button>
      </main>
    </div>
  );
}

export default App;
