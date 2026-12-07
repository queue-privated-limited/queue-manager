import "dotenv/config";
import { hashPassword } from "../src/lib/auth/password";
import { getPrisma } from "../src/lib/prisma";
import { getLocationQueueDate } from "../src/lib/queue/date";

async function main() {
  const prisma = getPrisma();
  const demoPassword = process.env.SEED_DEMO_PASSWORD ?? "DemoPass123!";
  const passwordHash = await hashPassword(demoPassword);

  const org = await prisma.organization.upsert({
    where: { slug: "rohikar-clinic" },
    update: {},
    create: {
      name: "Dr. Rohikar Clinic",
      slug: "rohikar-clinic",
    },
  });

  const providerUser = await prisma.user.upsert({
    where: { email: "provider@rohikar-clinic.example" },
    update: { passwordHash },
    create: {
      name: "Dr. Rohikar",
      email: "provider@rohikar-clinic.example",
      passwordHash,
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

  const operatorUser = await prisma.user.upsert({
    where: { email: "operator@rohikar-clinic.example" },
    update: { passwordHash },
    create: {
      name: "Front Desk Operator",
      email: "operator@rohikar-clinic.example",
      passwordHash,
      role: "OPERATOR",
      isVerified: true,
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

  const demoUser = await prisma.user.upsert({
    where: { email: "rohit@example.com" },
    update: { passwordHash },
    create: {
      name: "Rohit",
      email: "rohit@example.com",
      passwordHash,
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
      smsConsent: true,
      tokenNumber: 1,
      queueDate,
      entryType: "WALK_IN",
      status: "COMPLETED",
      notes: "Routine checkup completed",
      completedAt,
    },
  });

  // The seed runs on every dev deploy (QM-84), so it must work on any day and on a queue already
  // in use: the key is per day (idempotencyKey is unique across all dates), and nothing is added
  // if the demo patient already holds a place today.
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
        idempotencyKey: `seed-entry-rohit-${queueDate.toISOString().slice(0, 10)}`,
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
