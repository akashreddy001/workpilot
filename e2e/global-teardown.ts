import { deleteFixtures } from "./fixture";

export default async function globalTeardown() {
  await deleteFixtures();
}
