// A shipped file importing test support from src/test and from src/core/testing, statically and lazily.
import "../../test/setup.ts";

export { words } from "../../core/testing/rpc-fixture.ts";
export const loadFixture = () => import("../../core/testing/http-fixture.ts");
