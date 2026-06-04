const { PrismaClient } = require('@prisma/client');
const fs = require('fs');
const path = require('path');

const prisma = new PrismaClient();

async function main() {
  try {
    console.log('Connecting to database...');
    await prisma.$connect();

    // 1. Fetch table names (excluding prisma and system tables)
    const tables = await prisma.$queryRaw`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_type = 'BASE TABLE'
      AND table_name NOT LIKE '_prisma_migrations';
    `;

    const report = {
      timestamp: new Date().toISOString(),
      tables: []
    };

    console.log(`Found ${tables.length} tables. Introspecting...`);

    for (const { table_name } of tables) {
      console.log(`  Introspecting ${table_name}...`);
      
      // Fetch columns
      const columns = await prisma.$queryRawUnsafe(`
        SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_name = '${table_name}' AND table_schema = 'public';
      `);

      // Fetch constraints (Primary and Foreign Keys)
      const constraints = await prisma.$queryRawUnsafe(`
        SELECT
            tc.constraint_name, 
            tc.constraint_type, 
            kcu.column_name, 
            ccu.table_name AS foreign_table_name, 
            ccu.column_name AS foreign_column_name 
        FROM 
            information_schema.table_constraints AS tc 
            JOIN information_schema.key_column_usage AS kcu
              ON tc.constraint_name = kcu.constraint_name
              AND tc.table_schema = kcu.table_schema
            LEFT JOIN information_schema.constraint_column_usage AS ccu
              ON ccu.constraint_name = tc.constraint_name
              AND ccu.table_schema = tc.table_schema
        WHERE tc.table_name = '${table_name}' AND tc.table_schema = 'public';
      `);

      // Fetch indexes
      const indexes = await prisma.$queryRawUnsafe(`
        SELECT indexname, indexdef
        FROM pg_indexes
        WHERE tablename = '${table_name}' AND schemaname = 'public';
      `);

      // Fetch row count
      const countRes = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int as count FROM "${table_name}"`);
      const rowCount = countRes[0].count;

      // Fetch sample 3 records
      let sampleRecords = [];
      if (rowCount > 0) {
        sampleRecords = await prisma.$queryRawUnsafe(`SELECT * FROM "${table_name}" LIMIT 3`);
      }

      report.tables.push({
        name: table_name,
        rowCount,
        columns: columns.map(c => ({
          name: c.column_name,
          type: c.data_type,
          nullable: c.is_nullable === 'YES',
          default: c.column_default
        })),
        primaryKey: constraints.filter(c => c.constraint_type === 'PRIMARY KEY').map(c => c.column_name),
        foreignKeys: constraints.filter(c => c.constraint_type === 'FOREIGN KEY').map(c => ({
          column: c.column_name,
          referencedTable: c.foreign_table_name,
          referencedColumn: c.foreign_column_name
        })),
        indexes: indexes.map(i => ({
          name: i.indexname,
          definition: i.indexdef
        })),
        sampleRecords
      });
    }

    // Generate Relationships Tree
    const relationships = {};
    report.tables.forEach(t => {
      relationships[t.name] = t.foreignKeys.map(fk => `${fk.referencedTable} (${fk.column})`);
    });

    const outputDir = path.join(__dirname, '..', 'debug');
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir);
    }

    const outputPath = path.join(outputDir, 'schema-report.json');
    fs.writeFileSync(outputPath, JSON.stringify({ ...report, relationships }, null, 2));

    console.log(`\nReport saved to: ${outputPath}`);

    // Generate Summary
    console.log('\n--- DATABASE SCHEMA SUMMARY ---\n');
    report.tables.forEach(t => {
      console.log(`${t.name} (${t.rowCount} rows)`);
      t.foreignKeys.forEach(fk => {
        console.log(`  ├── ${fk.referencedTable} (${fk.column})`);
      });
    });

    console.log('\nTable Explanations:');
    const summaries = {
      states: 'Geographical states in India for categorical planning.',
      destinations: 'Major cities/regions within states.',
      zones: 'Sub-areas within destinations to group spots.',
      travel_spots: 'Points of interest (parks, lakes, etc.) with coordinates.',
      activities: 'Bookable things to do at specific travel spots.',
      travel_routes: 'Pre-calculated travel times/distances between spots.',
      users: 'Platform users (Travelers and Admins).',
      trips: 'Core trip container linked to a user and primary destination.',
      trip_destinations: 'Join table for trips covering multiple destinations.',
      trip_days: 'Individual days within a trip (Legacy system).',
      itinerary_items: 'Specific activities/spots on a trip day (Legacy system).',
      itinerary_days: 'Individual days within a trip (Modern system layer).',
      itinerary_slots: 'Time-slots (Morning/Afternoon/Evening) in a day (Intermediate system).',
      itinerary_spots: 'Spots assigned to a slot (Intermediate system).',
      slots: 'Modern time-slot model for block-based itineraries.',
      blocks: 'Individual events (Travel, Spot, Food) within a modern slot.',
      bookings: 'User bookings for activities.',
      booking_status_log: 'Audit trail of booking status changes.',
      bills: 'Invoices associated with bookings.',
      bill_items: 'Line items for specific bills.'
    };

    Object.entries(summaries).forEach(([table, desc]) => {
      if (report.tables.some(t => t.name === table)) {
        console.log(`- ${table}: ${desc}`);
      }
    });

    console.log('\nItinerary System Status:');
    console.log('- Modern System: slots, blocks (Used by recent Editor Mode update)');
    console.log('- Intermediate System: itinerary_days, itinerary_slots, itinerary_spots');
    console.log('- Legacy System: trip_days, itinerary_items (Unused or being phased out)');

  } catch (error) {
    console.error('Error during introspection:', error);
  } finally {
    await prisma.$disconnect();
  }
}

main();
