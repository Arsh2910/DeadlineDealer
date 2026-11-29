import "dotenv/config";
import { deriveExtractionDecision } from "./extraction/decision.js";
import { extractDeadline } from "./extraction/extraction-service.js";
import { extractionFixtures } from "./extraction/fixtures.js";

const fixtureId = process.argv[2] ?? extractionFixtures[0]?.id;
const fixture = extractionFixtures.find(({ id }) => id === fixtureId);

if (!fixture) {
  const available = extractionFixtures.map(({ id }) => id).join(", ");
  throw new Error(`Unknown fixture '${fixtureId}'. Available fixtures: ${available}`);
}

async function main(selectedFixture: (typeof extractionFixtures)[number]) {
  const extraction = await extractDeadline({
    preferences: {
      relevantCategories: [
        "assignment",
        "exam",
        "internship",
        "hackathon",
        "scholarship",
        "registration",
        "university_event",
      ],
      blockedCategories: ["shopping"],
    },
    email: {
      subject: selectedFixture.subject,
      body: selectedFixture.body,
      receivedAt: selectedFixture.receivedAt,
      userTimezone: selectedFixture.userTimezone,
    },
  });

  const decision = deriveExtractionDecision(extraction);

  console.log(`Fixture: ${selectedFixture.id}`);
  console.log("Email:");
  console.log(
    JSON.stringify(
      { subject: selectedFixture.subject, body: selectedFixture.body },
      null,
      2,
    ),
  );
  console.log("\nValidated AI extraction:");
  console.log(JSON.stringify(extraction, null, 2));
  console.log(`\nBackend decision: ${decision}`);
  console.log("\nExpected reference:");
  console.log(JSON.stringify(selectedFixture.expected, null, 2));
}

main(fixture).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown extraction error";
  console.error(`Extraction failed: ${message}`);
  process.exitCode = 1;
});
