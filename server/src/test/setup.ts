process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/twiggy_genie_test';
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test-jwt-secret-change-me-1234567890';
process.env.CONFIRMATION_SECRET =
  process.env.CONFIRMATION_SECRET ?? 'test-confirmation-secret-change-me-1234567890';
