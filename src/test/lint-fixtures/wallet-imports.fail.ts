// A shipped file in src/wallet importing what the wallet layer does not use: React, viem, the data layer, TanStack.
export { useState } from "react";
export { getAddress } from "viem";
export { createServices } from "../../data/index.ts";
export const loadQuery = () => import("@tanstack/react-query");
