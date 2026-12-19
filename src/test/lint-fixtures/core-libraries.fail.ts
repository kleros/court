// A shipped core module using what core runs without: React, wagmi, TanStack, the UI library, the browser, import.meta.
import { useState } from "react";
import { createConfig } from "wagmi";
export { QueryClient } from "@tanstack/react-query";
export const loadUi = () => import("@kleros/ui-components-library");
export const hooks = { useState, createConfig };
export const title = () => document.title;
export const stored = () => window.localStorage.getItem("key");
export const here = () => location.href;
export const base = import.meta.url;
