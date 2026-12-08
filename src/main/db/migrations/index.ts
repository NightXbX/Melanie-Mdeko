// Liste des migrations, dans l'ordre. Pour en ajouter une : créer NNN_nom.sql et l'importer ici.
// Ne jamais modifier une migration déjà livrée.
import m001 from './001_schema_initial.sql?raw'
import m002 from './002_recherche.sql?raw'
import m003 from './003_book_edition.sql?raw'
import m004 from './004_book_ajustements.sql?raw'
import m005 from './005_quantites_options_tendance.sql?raw'
import m006 from './006_teintes_reperes.sql?raw'
import m007 from './007_description_article.sql?raw'
import m008 from './008_homebyme_mail.sql?raw'
import m009 from './009_rognage.sql?raw'
import m010 from './010_devis_pages_retirees.sql?raw'
import m011 from './011_compte_rendu.sql?raw'
import m012 from './012_assistant.sql?raw'
import m013 from './013_objets_apercu.sql?raw'
import m014 from './014_verifie_a_la_main.sql?raw'
import m015 from './015_reperes_discussion.sql?raw'
import m016 from './016_calendrier.sql?raw'
import m017 from './017_moteur_images_par_defaut.sql?raw'
import m018 from './018_plafond_ia_100_dollars.sql?raw'

export const SOURCES: Record<string, string> = {
  '001_schema_initial': m001,
  '002_recherche': m002,
  '003_book_edition': m003,
  '004_book_ajustements': m004,
  '005_quantites_options_tendance': m005,
  '006_teintes_reperes': m006,
  '007_description_article': m007,
  '008_homebyme_mail': m008,
  '009_rognage': m009,
  '010_devis_pages_retirees': m010,
  '011_compte_rendu': m011,
  '012_assistant': m012,
  '013_objets_apercu': m013,
  '014_verifie_a_la_main': m014,
  '015_reperes_discussion': m015,
  '016_calendrier': m016,
  '017_moteur_images_par_defaut': m017,
  '018_plafond_ia_100_dollars': m018
}
