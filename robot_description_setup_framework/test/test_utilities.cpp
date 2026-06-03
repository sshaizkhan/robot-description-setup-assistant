// Copyright (c) 2026 Shahwaz Khan
// SPDX-License-Identifier: BSD-3-Clause
//
// Unit tests for the framework utility helpers (utilities.hpp / utilities.cpp):
// filesystem helpers, package-name extraction, tinyxml2 unique-insert and the
// YAML property accessor templates.
//
// These helpers are pure C++ (std::filesystem + tinyxml2 + yaml-cpp +
// ament_index_cpp) with no MoveIt coupling. utilities.cpp is compiled directly
// into this test executable, so the test never links the framework library
// (which is what carries the MoveIt dependency today).

#include <gtest/gtest.h>

#include <ament_index_cpp/get_package_prefix.hpp>  // ament_index_cpp::PackageNotFoundError
#include <filesystem>
#include <fstream>
#include <string>
#include <tinyxml2.h>
#include <yaml-cpp/yaml.h>

#include "robot_description_setup_framework/utilities.hpp"

namespace fs = std::filesystem;
using namespace robot_description;

namespace
{
int g_dir_counter = 0;

// Create a unique scratch directory under the system temp dir.
fs::path makeScratchDir()
{
  fs::path dir = fs::path(::testing::TempDir()) / "rdsa_utilities_tests" / std::to_string(g_dir_counter++);
  fs::remove_all(dir);
  fs::create_directories(dir);
  return dir;
}

void writeFile(const fs::path& path, const std::string& contents)
{
  fs::create_directories(path.parent_path());
  std::ofstream out(path);
  out << contents;
}
}  // namespace

// ---------------------------------------------------------------------------
// getSharePath
// ---------------------------------------------------------------------------
TEST(Utilities, GetSharePathThrowsForUnknownPackage)
{
  EXPECT_THROW(getSharePath("this_package_does_not_exist_xyz"),
               ament_index_cpp::PackageNotFoundError);
}

// ---------------------------------------------------------------------------
// createFolders / createParentFolders
// ---------------------------------------------------------------------------
TEST(Utilities, CreateFoldersCreatesNestedDirectories)
{
  fs::path root = makeScratchDir();
  fs::path nested = root / "a" / "b" / "c";
  ASSERT_FALSE(fs::exists(nested));
  EXPECT_TRUE(createFolders(nested));
  EXPECT_TRUE(fs::is_directory(nested));
}

TEST(Utilities, CreateFoldersOnExistingDirectoryReturnsTrue)
{
  fs::path root = makeScratchDir();
  EXPECT_TRUE(createFolders(root));  // already exists
}

TEST(Utilities, CreateParentFoldersCreatesParentOfFile)
{
  fs::path root = makeScratchDir();
  fs::path file = root / "x" / "y" / "data.txt";
  ASSERT_FALSE(fs::exists(file.parent_path()));
  EXPECT_TRUE(createParentFolders(file));
  EXPECT_TRUE(fs::is_directory(file.parent_path()));
}

// ---------------------------------------------------------------------------
// extractPackageNameFromPath
// ---------------------------------------------------------------------------
TEST(Utilities, ExtractPackageNameUsesNameTagFromPackageXml)
{
  fs::path root = makeScratchDir();
  fs::path pkg = root / "pkg_folder";
  writeFile(pkg / "package.xml",
            "<package format=\"3\"><name>my_real_pkg</name></package>");
  fs::path file = pkg / "config" / "robots.yaml";
  writeFile(file, "robots: {}");

  std::string package_name;
  fs::path relative;
  ASSERT_TRUE(extractPackageNameFromPath(file, package_name, relative));
  EXPECT_EQ(package_name, "my_real_pkg");
  EXPECT_EQ(relative, fs::path("config") / "robots.yaml");
}

TEST(Utilities, ExtractPackageNameFallsBackToFolderNameWhenXmlUnparsable)
{
  fs::path root = makeScratchDir();
  fs::path pkg = root / "fallback_pkg";
  // Not valid XML -> LoadFile fails -> name defaults to folder name.
  writeFile(pkg / "package.xml", "not xml at all");
  fs::path file = pkg / "file.txt";
  writeFile(file, "hello");

  std::string package_name;
  fs::path relative;
  ASSERT_TRUE(extractPackageNameFromPath(file, package_name, relative));
  EXPECT_EQ(package_name, "fallback_pkg");
}

// NOTE: the "no package found" path of extractPackageNameFromPath() is
// deliberately NOT exercised here. When no package.xml exists anywhere up the
// tree, the implementation walks parent_path() until the path is empty, but
// std::filesystem::path("/").parent_path() == "/", so it spins forever at the
// filesystem root. Asserting that contract would hang the suite; it is recorded
// here as a latent infinite-loop bug in the function rather than tested.

// ---------------------------------------------------------------------------
// uniqueInsert
// ---------------------------------------------------------------------------
TEST(Utilities, UniqueInsertCreatesElementWithAttributesAndText)
{
  tinyxml2::XMLDocument doc;
  auto* root = doc.NewElement("root");
  doc.InsertEndChild(root);

  tinyxml2::XMLElement* child =
      uniqueInsert(doc, *root, "joint", { { "name", "j1" } }, "body");
  ASSERT_NE(child, nullptr);
  EXPECT_STREQ(child->Name(), "joint");
  EXPECT_STREQ(child->Attribute("name"), "j1");
  EXPECT_STREQ(child->GetText(), "body");
}

TEST(Utilities, UniqueInsertReusesExistingMatchingElement)
{
  tinyxml2::XMLDocument doc;
  auto* root = doc.NewElement("root");
  doc.InsertEndChild(root);

  tinyxml2::XMLElement* first =
      uniqueInsert(doc, *root, "link", { { "name", "base", true } });
  tinyxml2::XMLElement* second =
      uniqueInsert(doc, *root, "link", { { "name", "base", true } });
  EXPECT_EQ(first, second) << "matching required attribute -> element reused";

  // Only one <link> child should exist.
  int count = 0;
  for (auto* e = root->FirstChildElement("link"); e; e = e->NextSiblingElement("link"))
    ++count;
  EXPECT_EQ(count, 1);
}

TEST(Utilities, UniqueInsertCreatesSeparateElementForDifferentRequiredAttr)
{
  tinyxml2::XMLDocument doc;
  auto* root = doc.NewElement("root");
  doc.InsertEndChild(root);

  tinyxml2::XMLElement* a = uniqueInsert(doc, *root, "link", { { "name", "base", true } });
  tinyxml2::XMLElement* b = uniqueInsert(doc, *root, "link", { { "name", "tool", true } });
  EXPECT_NE(a, b);

  int count = 0;
  for (auto* e = root->FirstChildElement("link"); e; e = e->NextSiblingElement("link"))
    ++count;
  EXPECT_EQ(count, 2);
}

// ---------------------------------------------------------------------------
// getYamlProperty
// ---------------------------------------------------------------------------
TEST(Utilities, GetYamlPropertyReadsPresentValue)
{
  YAML::Node node = YAML::Load("name: ur5\ncount: 6");
  std::string name;
  EXPECT_TRUE(getYamlProperty(node, "name", name, std::string("default")));
  EXPECT_EQ(name, "ur5");

  int count = 0;
  EXPECT_TRUE(getYamlProperty(node, "count", count, 0));
  EXPECT_EQ(count, 6);
}

TEST(Utilities, GetYamlPropertyReturnsDefaultForMissingKey)
{
  YAML::Node node = YAML::Load("name: ur5");
  std::string missing;
  EXPECT_FALSE(getYamlProperty(node, "absent", missing, std::string("fallback")));
  EXPECT_EQ(missing, "fallback");
}

TEST(Utilities, GetYamlPropertyPathOverload)
{
  YAML::Node node = YAML::Load("urdf: urdf/robot.xacro");
  fs::path stored;
  EXPECT_TRUE(getYamlProperty(node, "urdf", stored, std::string("")));
  EXPECT_EQ(stored, fs::path("urdf/robot.xacro"));

  // Contract note: unlike the templated overload (which always writes the
  // default into storage), the std::filesystem::path overload only assigns
  // storage when the key is present. On a missing key it returns false and
  // leaves the output path untouched.
  fs::path defaulted;  // default-constructed -> empty
  EXPECT_FALSE(getYamlProperty(node, "missing", defaulted, std::string("def/path")));
  EXPECT_TRUE(defaulted.empty());
}

int main(int argc, char** argv)
{
  ::testing::InitGoogleTest(&argc, argv);
  return RUN_ALL_TESTS();
}
