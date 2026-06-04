SELECT t.id, t.title, d."dayNumber" 
FROM trips t 
JOIN itinerary_days d ON t.id = d."tripId" 
LIMIT 5;
