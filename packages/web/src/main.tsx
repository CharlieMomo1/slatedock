import React from "react";
import { createRoot } from "react-dom/client";
import { Library } from "lucide-react";
import "./style.css";
createRoot(document.getElementById("root")!).render(
  <main className="mx-auto max-w-3xl p-10">
    <h1 className="flex items-center gap-3 text-3xl font-bold">
      <Library />
      Slatedock
    </h1>
    <a className="mt-6 block text-blue-700 underline" href="/api/courses">
      View local courses (JSON)
    </a>
  </main>,
);
