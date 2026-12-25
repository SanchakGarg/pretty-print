import { QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";

import { queryClient } from "@client/lib/api";
import { router } from "@client/router";

import { ThemePicker } from "./ui/theme/theme-picker";
import { Toaster } from "./ui/toast";
import { TooltipLayer } from "./ui/tooltip";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <Toaster>
          <RouterProvider router={router} />
          {/* Pinned to the top right of every page, sign-in included. */}
          <ThemePicker />
          {/* Every title on the site shows as the marker hover label. */}
          <TooltipLayer />
        </Toaster>
      </MotionConfig>
    </QueryClientProvider>
  </StrictMode>,
);
