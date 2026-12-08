-- Retouche d'images : fin du duel. GPT Image devient le moteur par défaut (une seule image par demande),
-- Nano Banana reste au choix. Les Réglages enregistrés avec Nano Banana en premier sont remis dans cet ordre.
UPDATE settings
SET value = json_array(json_extract(value, '$[1]'), json_extract(value, '$[0]'))
WHERE key = 'ai_models'
  AND json_valid(value)
  AND json_array_length(value) = 2
  AND json_extract(value, '$[0]') LIKE 'google/%'
  AND json_extract(value, '$[1]') LIKE 'openai/%';
