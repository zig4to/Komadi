-- Lastna tema skladbe: črna podlaga + skoraj prozorna slika (npr. ovitek albuma)
-- v ozadju pregledovalnika akordov in Sam Špili. Oblika: { "image": "<url>" }.
-- Postavitev (sredina / desno / izklopljeno) izbere uporabnik v ⚙ → Tema (na napravi).
alter table songs add column if not exists song_theme jsonb;
