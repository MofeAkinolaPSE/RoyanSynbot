-- The result PDFs printed "..., Lagos, Nigeria." before the companies list (376); the list was seeded from the invoice,
-- which left the country off. Put it back on both addresses, only where nobody has changed them since.
UPDATE royan_companies SET address = '72, Aina Street, Ojodu, Lagos, Nigeria'
 WHERE code = 'ROYAN' AND address = '72, Aina Street, Ojodu, Lagos';
UPDATE royan_companies SET address = '74, Aina Street, off Ogunnisi Road, Ojodu Berger, Lagos, Nigeria'
 WHERE code = 'SCANCARE' AND address = '74, Aina Street, off Ogunnisi Road, Ojodu Berger, Lagos';
