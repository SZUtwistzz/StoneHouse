import { mountCourse } from "./main.jsx";
import coursework from "./content/java-coursework.js";
import projects from "./content/java-projects.js";
import Ngordnet from "./featured/Ngordnet.jsx";

mountCourse({ ...coursework, ...projects }, Ngordnet);
