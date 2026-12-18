import "dotenv/config";
import { upsertWithKnownPassword } from "../src/lib/auth/accountPassword";
import { hashPassword } from "../src/lib/auth/password";
import { operatorOwner } from "../src/lib/operators/operators";
import { getPrisma } from "../src/lib/prisma";
import { getLocationQueueDate } from "../src/lib/queue/date";
import { seedDemoPassword } from "../src/lib/seed/demoPassword";

async function main() {
  // QM-175: no default password; checked before the database is touched.
  const demoPassword = seedDemoPassword();
  const prisma = getPrisma();
  const passwordHash = await hashPassword(demoPassword);

  const org = await prisma.organization.upsert({
    where: { slug: "rohikar-clinic" },
    update: {},
    create: {
      name: "Dr. Rohikar Clinic",
      slug: "rohikar-clinic",
      // QM-81: seeded clinics are approved, so visitors can see them.
      reviewStatus: "APPROVED",
      reviewedAt: new Date(),
    },
  });

  const providerUser = await upsertWithKnownPassword(prisma, {
    email: "provider@rohikar-clinic.example",
    hash: passwordHash,
    update: {},
    create: {
      name: "Dr. Rohikar",
      role: "SERVICE_PROVIDER",
      isVerified: true,
    },
  });

  await prisma.serviceProviderProfile.upsert({
    where: { userId: providerUser.id },
    update: {},
    create: {
      userId: providerUser.id,
      organizationId: org.id,
      category: "Clinic",
      specialty: "General Physician",
    },
  });

  const location = await prisma.serviceLocation.upsert({
    where: { id: "seed-loc-rohikar-main" },
    update: {},
    create: {
      id: "seed-loc-rohikar-main",
      organizationId: org.id,
      name: "Andheri West OPD",
      address: "Mumbai, MH",
      timezone: "Asia/Kolkata",
      isQueueOpen: true,
      notifyThreshold: 2,
    },
  });

  // QM-67: an operator account belongs to one organization. If this address is already someone
  // else's account (another clinic invited it, or it isn't an operator), stop instead of turning
  // it into this clinic's desk login.
  const operatorEmail = "operator@rohikar-clinic.example";
  const existingOperator = await prisma.user.findUnique({ where: { email: operatorEmail } });
  if (existingOperator) {
    const owner = await prisma.$transaction((tx) => operatorOwner(tx, existingOperator));
    if (existingOperator.role !== "OPERATOR" || owner !== org.id) {
      throw new Error(`${operatorEmail} already belongs to another account or clinic; the seed will not take it over.`);
    }
  }

  const operatorUser = await upsertWithKnownPassword(prisma, {
    email: operatorEmail,
    hash: passwordHash,
    update: {},
    create: {
      name: "Front Desk Operator",
      role: "OPERATOR",
      isVerified: true,
      operatorOrganizationId: org.id,
    },
  });

  await prisma.locationOperator.upsert({
    where: {
      locationId_userId: {
        locationId: location.id,
        userId: operatorUser.id,
      },
    },
    update: { isActive: true },
    create: {
      locationId: location.id,
      userId: operatorUser.id,
      isActive: true,
    },
  });

  const demoUser = await upsertWithKnownPassword(prisma, {
    email: "rohit@example.com",
    hash: passwordHash,
    update: {},
    create: {
      name: "Rohit",
      phone: "+919876543210",
      role: "USER",
      isVerified: true,
    },
  });

  const queueDate = getLocationQueueDate(location.timezone);
  const completedAt = new Date();

  await prisma.queueEntry.upsert({
    where: {
      locationId_queueDate_tokenNumber: {
        locationId: location.id,
        queueDate,
        tokenNumber: 1,
      },
    },
    update: {},
    create: {
      locationId: location.id,
      patientName: "Asha (Walk-In)",
      gender: "FEMALE",
      age: 34,
      phoneNumber: "+919800000001",
      // QM-221: walk-ins store no SMS consent until QM-215.
      smsConsent: false,
      tokenNumber: 1,
      queueDate,
      entryType: "WALK_IN",
      status: "COMPLETED",
      notes: "Routine checkup completed",
      completedAt,
    },
  });

  // The seed runs on every dev deploy (QM-84), so it must work on any day and on a queue already
  // in use: no idempotencyKey (it is unique across all dates, and a fixed or guessable one could be
  // claimed first), and nothing is added if the demo patient already holds a place today.
  const demoEntryToday = await prisma.queueEntry.findFirst({
    where: { locationId: location.id, queueDate, userId: demoUser.id },
    select: { id: true },
  });
  if (!demoEntryToday) {
    await prisma.queueEntry.upsert({
      where: {
        locationId_queueDate_tokenNumber: {
          locationId: location.id,
          queueDate,
          tokenNumber: 2,
        },
      },
      update: {},
      create: {
        locationId: location.id,
        userId: demoUser.id,
        patientName: demoUser.name,
        phoneNumber: demoUser.phone ?? "+919876543210",
        smsConsent: true,
        tokenNumber: 2,
        queueDate,
        entryType: "ONLINE",
        status: "WAITING",
      },
    });
  }

  console.log("Seeded Queue Manager demo organization, location, roles, and queue entries.");
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
