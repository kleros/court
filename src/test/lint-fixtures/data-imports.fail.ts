// A shipped file in src/data importing what the data layer does not use: wagmi, React, the app root, viem.
export { createConfig } from "wagmi";
export { useState } from "react";
export { App } from "../../App.tsx";
export const loadViem = () => import("viem");
