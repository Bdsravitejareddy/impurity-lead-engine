import { defineConfig } from 'vite'; import react from '@vitejs/plugin-react';
// Libraries go in their own chunks so an app-only deploy keeps them cached in
// the browser (/assets/* is immutable, see public/_headers). pdfjs-dist stays
// a lazy chunk: it is loaded only when a profile PDF is imported.
export default defineConfig({plugins:[react()],build:{rolldownOptions:{output:{codeSplitting:{groups:[
  {name:'react',test:/node_modules[\\/](react|react-dom|scheduler)[\\/]/,priority:2},
  {name:'supabase',test:/node_modules[\\/]@supabase[\\/]/,priority:1},
]}}}}});
