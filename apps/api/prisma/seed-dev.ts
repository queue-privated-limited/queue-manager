import "dotenv/config";
import { upsertWithKnownPassword } from "../src/lib/auth/accountPassword";
import { hashPassword, verifyPassword } from "../src/lib/auth/password";
import {
  DEV_CLINICS,
  DEV_VISITORS,
  DEV_WALK_INS,
  devDeskEmail,
  devListingAddress,
  devLocationId,
  devOwnerEmail,
} from "../src/lib/dev/devClinics";
import { getPrisma } from "../src/lib/prisma";
import { getLocationQueueDate } from "../src/lib/queue/date";
import { seedDemoPassword } from "../src/lib/seed/demoPassword";

/**
 * Development database only (QM-85): real Goregaon East clinics with demo staff accounts, one
 * demo visitor and the e2e suite's own visitor (QM-200). This is the only seed the dev environment gets.
 * Runs on every dev deploy, so it must be safe to repeat on any day and on a queue in use.
 */
type Prisma = ReturnType<typeof getPrisma>;

/**
 * The demo addresses are guessable, so someone may have registered one. The seed is about to give
 * that row a staff role and the demo password. A row that does not already hold the demo role and
 * the demo password is not ours yet: sign out whoever holds it first, so a session opened before
 * the takeover can't ride along (QM-88). Accounts already on the demo password keep their
 * sessions, so a deploy does not sign testers out.
 */
async function signOutUnlessDemoAccount(
  prisma: Prisma,
  email: string,
  role: "USER" | "OPERATOR" | "SERVICE_PROVIDER",
  demoPassword: string,
) {
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, role: true, passwordHash: true },
  });
  if (!existing) return;
  const isDemoAccount = existing.role === role && (await verifyPassword(demoPassword, existing.passwordHash));
  if (!isDemoAccount) {
    await prisma.refreshToken.updateMany({
      where: { userId: existing.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

async function main() {
  // Explicit opt-in, set only by the dev job: this data must never reach production.
  if (process.env.SEED_DEV_DATA !== "true") {
    throw new Error("Refusing to seed dev clinics: set SEED_DEV_DATA=true (development database only).");
  }
  // QM-175: required, and never the public demo password outside a local database.
  const demoPassword = seedDemoPassword();

  const prisma = getPrisma();
  const passwordHash = await hashPassword(demoPassword);

  // The testers' demo visitor, and the e2e suite's own (QM-200).
  for (const visitor of DEV_VISITORS) {
    await signOutUnlessDemoAccount(prisma, visitor.email, "USER", demoPassword);
    await upsertWithKnownPassword(prisma, {
      email: visitor.email,
      hash: passwordHash,
      update: { role: "USER", isVerified: true, deletedAt: null },
      create: {
        name: visitor.name,
        phone: visitor.phone,
        role: "USER",
        isVerified: true,
      },
    });
  }

  for (const clinic of DEV_CLINICS) {
    const org = await prisma.organization.upsert({
      where: { slug: clinic.slug },
      // QM-81: the demo clinics are approved, so visitors on dev can see them.
      update: { name: clinic.name, deletedAt: null, reviewStatus: "APPROVED" },
      create: { name: clinic.name, slug: clinic.slug, reviewStatus: "APPROVED", reviewedAt: new Date() },
    });

    await signOutUnlessDemoAccount(prisma, devOwnerEmail(clinic), "SERVICE_PROVIDER", demoPassword);
    const owner = await upsertWithKnownPassword(prisma, {
      email: devOwnerEmail(clinic),
      hash: passwordHash,
      update: { role: "SERVICE_PROVIDER", isVerified: true, deletedAt: null },
      create: {
        name: `${clinic.name} owner (demo)`,
        role: "SERVICE_PROVIDER",
        isVerified: true,
      },
    });
    await prisma.serviceProviderProfile.upsert({
      where: { userId: owner.id },
      update: { organizationId: org.id, category: clinic.category, specialty: clinic.specialty },
      create: { userId: owner.id, organizationId: org.id, category: clinic.category, specialty: clinic.specialty },
    });

    // Open/closed and the threshold are left alone after creation, so testing them survives a
    // deploy. A location deleted while testing comes back, reopened (deleting also closes it).
    const wasDeleted = await prisma.serviceLocation.findFirst({
      where: { id: devLocationId(clinic), deletedAt: { not: null } },
      select: { id: true },
    });
    const location = await prisma.serviceLocation.upsert({
      where: { id: devLocationId(clinic) },
      update: {
        name: clinic.name,
        address: devListingAddress(clinic),
        deletedAt: null,
        ...(wasDeleted ? { isQueueOpen: true } : {}),
      },
      create: {
        id: devLocationId(clinic),
        organizationId: org.id,
        name: clinic.name,
        address: devListingAddress(clinic),
        timezone: "Asia/Kolkata",
        isQueueOpen: true,
        notifyThreshold: 2,
      },
    });

    await signOutUnlessDemoAccount(prisma, devDeskEmail(clinic), "OPERATOR", demoPassword);
    const desk = await upsertWithKnownPassword(prisma, {
      email: devDeskEmail(clinic),
      hash: passwordHash,
      update: { role: "OPERATOR", isVerified: true, deletedAt: null, operatorOrganizationId: org.id },
      create: {
        name: `${clinic.name} front desk (demo)`,
        role: "OPERATOR",
        isVerified: true,
        operatorOrganizationId: org.id,
      },
    });
    // The demo desk addresses are reserved: whatever account holds one becomes this clinic's desk
    // (QM-88). An operator account belongs to one organization (QM-67), so anything tying it to
    // another clinic goes, and it can never work two clinics' queues.
    await prisma.locationOperator.deleteMany({
      where: { userId: desk.id, location: { organizationId: { not: org.id } } },
    });
    await prisma.locationOperator.upsert({
      where: { locationId_userId: { locationId: location.id, userId: desk.id } },
      update: { isActive: true },
      create: { locationId: location.id, userId: desk.id, isActive: true },
    });

    // A few demo walk-ins, only while the queue is open and on a day nobody has joined yet. One statement, and
    // skipDuplicates, so a real join arriving at the same moment can't fail the deploy.
    const queueDate = getLocationQueueDate(location.timezone);
    const entriesToday = await prisma.queueEntry.count({ where: { locationId: location.id, queueDate } });
    if (location.isQueueOpen && entriesToday === 0) {
      await prisma.queueEntry.createMany({
        data: DEV_WALK_INS.map((walkIn, index) => ({
          locationId: location.id,
          patientName: walkIn.patientName,
          phoneNumber: walkIn.phoneNumber,
          smsConsent: false,
          tokenNumber: index + 1,
          queueDate,
          entryType: "WALK_IN" as const,
          status: "WAITING" as const,
        })),
        skipDuplicates: true,
      });
    }
  }

  console.log(`Seeded ${DEV_CLINICS.length} Goregaon East clinics for development.`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("Dev seed failed:", err);
  process.exit(1);
});
