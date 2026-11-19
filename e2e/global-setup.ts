import { createFixture, deleteFixtures } from "./fixture";

export default async function globalSetup() {
  await deleteFixtures(); // leftovers from an interrupted run
  await createFixture();
}
